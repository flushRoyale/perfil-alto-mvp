// The edge assembly (stage A3): builds the HTTP listeners and the services that live at the edge - NotifyService +
// notify.dispatch, BorrowerAuthService, OrgAuthService, the API gateway and the webhook dispatcher - from the
// platform core. `createPlatform` / main.ts (stage A4) calls createEdge, mounts the module routes through
// `edge.apps.<kind>.routes(key)`, registers `edge.jobs()` with the scheduler and starts `edge.listen()`.
import type { MessagingProvider } from '../../contracts/adapters.ts';
import type { ModuleManifest } from '../../contracts/module.ts';
import type { AlertService, ControlPlaneHandle, EventBus, FraudFlagService, JobsService, Logger, PlaneRegistry } from '../../contracts/platform.ts';
import type { PlatformAuditService } from '../audit/service.ts';
import type { PlatformClock } from '../clock/index.ts';
import type { AppConfig } from '../config/schema.ts';
import type { PlatformFieldCrypto } from '../crypto/field.ts';
import type { PlatformIdService } from '../ids/index.ts';
import { createBorrowerAuth, type BorrowerAuth } from '../auth/borrower/index.ts';
import { createOrgAuth, type OrgAuth } from '../auth/org/index.tsx';
import { createApiGateway, type ApiGateway } from './api-gateway/gateway.ts';
import type { PlatformServices } from '../../contracts/platform.ts';
import type { Services } from '../../contracts/services.ts';
import type { ScopedDataProvider } from '../../contracts/module.ts';
import type { ScopeType } from '../../contracts/vocab.ts';
import { staticGeoIp } from '../security/geoip.ts';
import type { GeoIp } from '../../contracts/adapters.ts';
import {
  createMockMessagingProvider, createNotifyDispatcher, createNotifyService, createTemplateRegistry, jsonlOutbox, outboxEmail, registerReceiptsHook, teeOutbox,
  type OutboxSink, type PlatformNotifyService,
} from '../notify/index.ts';
import { createBotGuard, type PlatformBotGuard } from '../security/botGuard.ts';
import { createApp, type HttpApp } from './app.ts';
import { createOutbound, type Outbound } from './outbound.ts';
import { ListenerConfigError, startListener, startRedirectListener, type RunningListener } from './listeners.ts';
import { createWebhookDispatcher, httpsTransport, type WebhookTransport } from '../webhooks/index.ts';
import { readDevPki } from '../security/pki.ts';
import { devtoolsHome, devtoolsSession } from '../devtools/index.tsx';
import { ROUTES } from '../../contracts/routes.ts';
import type { JobDef } from '../../contracts/module.ts';
import path from 'node:path';

/** Public origins, read at call time (tests on port 0 update them after listening). */
export interface EdgeOrigins { web: string; partner: string; console: string; api: string; devtools: string }

export interface EdgeDeps {
  config: AppConfig;
  clock: PlatformClock;
  log: Logger;
  ids: PlatformIdService;
  planes: PlaneRegistry;
  control: ControlPlaneHandle;
  crypto: PlatformFieldCrypto;
  audit: PlatformAuditService;
  /** Bus bound to producer 'foundation'. */
  events: EventBus;
  jobs: JobsService;
  manifests: readonly ModuleManifest[];
  alerts?: Pick<AlertService, 'raise'>;
  fraud?: Pick<FraudFlagService, 'raise'>;
  /** Messaging provider (default: the mock, writing var/<plane>/outbox.jsonl). */
  provider?: MessagingProvider & { drainReceipts?: () => { providerRef: string; status: 'delivered' | 'failed' }[] };
  /** Extra outbox sink (tests: MemoryOutbox). */
  outbox?: OutboxSink;
  /** Write the JSONL dev outbox (default true outside tests). */
  jsonlOutbox?: boolean;
  /** ops.mode = contingency (runtime settings, stage A4). */
  contingency?: () => boolean;
  /** GeoIp for org logins (default: the static table of §1.2). */
  geoip?: GeoIp;
  /** platform + services for scoped-data providers (LenderReadCtx), assembled by createPlatform (stage A4). */
  readContext?: () => { platform: PlatformServices; services: Services };
  /** TLS material (default: var/certs written by `npm run setup`; absent ⇒ no api listener and no webhook delivery). */
  tls?: EdgeTls | null;
  /** Webhook transport override (tests). */
  webhookTransport?: WebhookTransport;
}

/** Certificates of §5.6 / §5.10 (dev: the dev CA in var/certs). */
export interface EdgeTls {
  /** `server-localhost`: web listeners with HTTPS and the api listener. */
  server: { key: string; cert: string };
  /** CA bundle lender client certificates must chain to (api mTLS). */
  lenderClientCa: readonly string[];
  /** Our webhook client certificate and the CA bundle of the lenders' webhook servers. */
  webhookClient?: { keyPem: string; certPem: string };
  lenderServerCa?: readonly string[];
}

/** Reads the dev PKI written by `npm run setup` (var/certs); null when it does not exist yet. */
export function loadEdgeTls(certsDir: string): EdgeTls | null {
  const pki = readDevPki(certsDir);
  if (!pki) return null;
  return { server: { key: pki.server.keyPem, cert: pki.server.certPem }, lenderClientCa: [pki.ca.certPem],
    webhookClient: { keyPem: pki.webhookClient.keyPem, certPem: pki.webhookClient.certPem }, lenderServerCa: [pki.ca.certPem] };
}

export interface Edge {
  origins: EdgeOrigins;
  outbound: Outbound;
  provider: MessagingProvider;
  notify: PlatformNotifyService;
  notifyDispatcher: ReturnType<typeof createNotifyDispatcher>;
  borrowerAuth: BorrowerAuth;
  orgAuth: OrgAuth;
  gateway: ApiGateway;
  webhooks: ReturnType<typeof createWebhookDispatcher> | null;
  botGuard: PlatformBotGuard;
  apps: { web: HttpApp; partner: HttpApp; console: HttpApp; api: HttpApp; devtools: HttpApp | null };
  /** Foundation jobs that live at the edge (notify.dispatch, webhooks.dispatch, auth.offboard_sync). */
  jobs(): JobDef[];
  /** Starts every listener of the config (§3.1); port 0 updates the origins. Returns the running listeners. */
  listen(o?: { ports?: Partial<Record<'web' | 'partner' | 'console' | 'api' | 'devtools' | 'httpRedirect', number>>; kinds?: readonly ('web' | 'partner' | 'console' | 'api' | 'devtools')[] }): Promise<RunningListener[]>;
  /** Route constants nobody serves yet (the boot warning, §2.3 item 3). */
  unservedRoutes(): string[];
}

export function createEdge(d: EdgeDeps): Edge {
  const cfg = d.config;
  const origins: EdgeOrigins = { ...cfg.origins, devtools: `http://localhost:${cfg.ports.devtools}` };
  const web = d.planes.webPlane();
  const webKms = () => d.planes.webPlane().kms;
  const outbound = createOutbound({
    clock: d.clock, log: d.log,
    onStateChange: async (adapter, state) => {
      await d.audit.appendDetached('control', { action: state === 'open' ? 'system.breaker.opened' : 'system.breaker.closed', outcome: 'success',
        actor: { type: 'system' }, details: { adapter: adapter.replace(/[^A-Za-z0-9_.:/#-]/g, '_').slice(0, 80) } });
    },
    onProlongedOpen: async (adapter) => {
      await d.alerts?.raise({ rule: 'A15', severity: 'medium', dedupeKey: `breaker:${adapter}`, subject: { adapter } });
    },
  });
  const sinks: OutboxSink[] = [];
  if (d.jsonlOutbox ?? cfg.nodeEnv !== 'test') sinks.push(jsonlOutbox(path.join(cfg.varDir, web.id.toLowerCase(), 'outbox.jsonl')));
  if (d.outbox) sinks.push(d.outbox);
  const outbox = teeOutbox(...sinks);
  const provider = d.provider ?? createMockMessagingProvider({ secret: web.kms.hmac('session', Buffer.from('mock-messaging-provider')), clock: d.clock, outbox });
  const registry = createTemplateRegistry(d.manifests, { webOrigin: origins.web, orgOrigin: origins.console });
  const notify = createNotifyService({
    registry, crypto: d.crypto, ids: d.ids, clock: d.clock, audit: d.audit, jobs: d.jobs, provider, control: d.control, origins,
    ...(d.alerts ? { alerts: d.alerts } : {}), outbox, log: d.log,
  });
  const notifyDispatcher = createNotifyDispatcher({
    registry, crypto: d.crypto, clock: d.clock, ids: d.ids, provider, outbound, origins, control: d.control, email: outboxEmail(outbox, d.clock),
    isWebPlane: (p) => p.id === d.planes.webPlane().id, log: d.log,
  });
  const botGuard = createBotGuard({ secret: web.kms.hmac('session', Buffer.from('botguard-form-token')), clock: d.clock });

  const borrowerAuth = createBorrowerAuth({
    plane: () => d.planes.webPlane(), kms: webKms, crypto: d.crypto, clock: d.clock, ids: d.ids, audit: d.audit, notify, events: d.events, botGuard,
    origins, launchMode: cfg.launchMode, defaults: cfg.defaults, pinProfile: cfg.pinArgon2Profile, clientIp: (c) => webApp.clientIp(c),
    ...(d.alerts ? { alerts: d.alerts } : {}), ...(d.fraud ? { fraud: d.fraud } : {}), ...(d.contingency ? { contingency: d.contingency } : {}), log: d.log,
  });

  const webApp = createApp({
    kind: 'web', launchMode: cfg.launchMode, https: cfg.https, origin: () => origins.web, plane: web.id, clock: d.clock, log: d.log,
    requestId: () => d.ids.requestId(), trustProxyCidrs: cfg.trustProxyCidrs, rootDir: cfg.rootDir,
    ...(d.alerts ? { alerts: d.alerts } : {}),
    csrfHmac: (x) => webKms().hmac('session', x), session: borrowerAuth.session, guards: borrowerAuth.pageGuards,
    csrfExempt: (p) => p.startsWith('/hooks/'),
  });
  const fw = webApp.routes('foundation');
  borrowerAuth.registerRoutes(fw);
  registerReceiptsHook(fw, { provider, plane: () => d.planes.webPlane(), clock: d.clock });

  // org listeners (partner, console): passkey-only login, invites, sessions (§6.2)
  const orgApps: Partial<Record<'partner' | 'console', HttpApp>> = {};
  const orgAuth: OrgAuth = createOrgAuth({
    control: d.control, plane: () => d.planes.webPlane(), webKms, crypto: d.crypto, clock: d.clock, ids: d.ids, audit: d.audit, notify,
    geoip: d.geoip ?? staticGeoIp, origins, launchMode: cfg.launchMode,
    clientIp: (c) => (orgApps[c.var.appKind as 'partner' | 'console'] ?? webApp).clientIp(c),
    ...(d.alerts ? { alerts: d.alerts } : {}), log: d.log,
  });
  for (const kind of ['partner', 'console'] as const) {
    const l = orgAuth.layer(kind);
    const h = createApp({
      kind, launchMode: cfg.launchMode, https: cfg.https, origin: () => origins[kind], plane: web.id, clock: d.clock, log: d.log,
      requestId: () => d.ids.requestId(), trustProxyCidrs: cfg.trustProxyCidrs, rootDir: cfg.rootDir,
      ...(d.alerts ? { alerts: d.alerts } : {}),
      csrfHmac: (x) => d.control.kms.hmac('session', x), session: l.session, guards: l.pageGuards,
    });
    orgAuth.registerRoutes(h.routes('foundation'), kind);
    orgApps[kind] = h;
  }

  // api listener (HTTPS + mTLS): the gateway; the lender module's ApiRouteDefs are registered from the manifests (E2)
  const providers = new Map<ScopeType, ScopedDataProvider>();
  for (const m of d.manifests) for (const p of m.scopedDataProviders ?? []) providers.set(p.scopeType, p);
  const gateway = createApiGateway({
    control: d.control, planes: d.planes, crypto: d.crypto, clock: d.clock, ids: d.ids, audit: d.audit, log: d.log, origins,
    launchMode: cfg.launchMode, trustProxyCidrs: cfg.trustProxyCidrs, rootDir: cfg.rootDir, provider: (t) => providers.get(t),
    ...(d.alerts ? { alerts: d.alerts } : {}), ...(d.readContext ? { readContext: d.readContext } : {}),
  });
  gateway.register(d.manifests.flatMap((m) => m.apiRoutes ?? []));

  // webhooks to lenders (mTLS client certificate + RFC 9421), when the TLS material exists
  const tls = d.tls === undefined ? loadEdgeTls(path.join(cfg.varDir, 'certs')) : d.tls;
  const transport = d.webhookTransport ?? (tls?.webhookClient && tls.lenderServerCa
    ? httpsTransport({ clientCert: tls.webhookClient, ca: tls.lenderServerCa, allowLoopback: cfg.launchMode === 'dev' }) : null);
  const webhooks = transport ? createWebhookDispatcher({ control: d.control, clock: d.clock, outbound, transport, log: d.log, ...(d.alerts ? { alerts: d.alerts } : {}) }) : null;

  // devtools (127.0.0.1, LAUNCH_MODE=dev only; the tools themselves are stage A4, modules mount under /m/<key>)
  const devtoolsHmac = (x: Buffer): Buffer => webKms().hmac('session', Buffer.concat([Buffer.from('devtools\u0000'), x]));
  const devtools = cfg.launchMode === 'dev' && cfg.devtools.enabled ? createApp({
    kind: 'devtools', launchMode: cfg.launchMode, https: false, origin: () => origins.devtools, plane: web.id, clock: d.clock, log: d.log,
    requestId: () => d.ids.requestId(), trustProxyCidrs: [], rootDir: cfg.rootDir,
    csrfHmac: devtoolsHmac, session: devtoolsSession(devtoolsHmac),
  }) : null;
  if (devtools) devtools.routes('foundation').get(ROUTES.devtools.home, { guard: 'public' }, (c) => devtoolsHome(c));

  const apps = { web: webApp, partner: orgApps.partner as HttpApp, console: orgApps.console as HttpApp, api: gateway.app, devtools };
  return {
    origins, outbound, provider, notify, notifyDispatcher, borrowerAuth, orgAuth, gateway, webhooks, botGuard, apps,
    jobs: () => [notifyDispatcher.job, orgAuth.offboardSyncJob, ...(webhooks ? [webhooks.job] : [])],
    async listen(o = {}) {
      const started: RunningListener[] = [];
      try {
        if (cfg.https && !tls) throw new ListenerConfigError('HTTPS listeners need the TLS material (var/certs; run npm run setup)');
        const web = cfg.https && tls ? { tls: { key: tls.server.key, cert: tls.server.cert } } : {};
        const want = (k: 'web' | 'partner' | 'console' | 'api' | 'devtools'): boolean => !o.kinds || o.kinds.includes(k);
        for (const kind of ['web', 'partner', 'console'] as const) {
          if (!want(kind)) continue;
          const l = await startListener({ kind, app: apps[kind].app, host: cfg.bind[kind], port: o.ports?.[kind] ?? cfg.ports[kind], launchMode: cfg.launchMode, ...web });
          started.push(l);
          if ((o.ports?.[kind] ?? cfg.ports[kind]) === 0) origins[kind] = l.origin;
        }
        // staging / pilot: plain HTTP only redirects to the HTTPS web origin (§5.10)
        if (cfg.https && cfg.launchMode !== 'dev' && want('web')) {
          started.push(await startRedirectListener({ host: cfg.bind.web, port: o.ports?.httpRedirect ?? cfg.ports.httpRedirect, target: () => origins.web }));
        }
        if (tls && want('api')) {
          const l = await startListener({ kind: 'api', app: apps.api.app, host: cfg.bind.api, port: o.ports?.api ?? cfg.ports.api, launchMode: cfg.launchMode,
            tls: { key: tls.server.key, cert: tls.server.cert }, clientCa: tls.lenderClientCa });
          started.push(l);
          if ((o.ports?.api ?? cfg.ports.api) === 0) origins.api = l.origin;
        } else if (!tls && want('api')) {
          d.log.warn('edge.api_listener_skipped', { reason: 'no TLS material (run npm run setup)' });
        }
        if (devtools && want('devtools')) {
          const l = await startListener({ kind: 'devtools', app: devtools.app, host: cfg.bind.devtools, port: o.ports?.devtools ?? cfg.ports.devtools, launchMode: cfg.launchMode });
          started.push(l);
          if ((o.ports?.devtools ?? cfg.ports.devtools) === 0) origins.devtools = l.origin;
        }
        return started;
      } catch (e) {
        for (const l of started) await l.close();
        throw e;
      }
    },
    unservedRoutes() {
      const served = new Set<string>();
      for (const h of [apps.web, apps.partner, apps.console, apps.api, ...(apps.devtools ? [apps.devtools] : [])]) for (const e of h.inventory.entries()) served.add(`${e.app} ${e.path}`);
      return Object.values(ROUTES).flatMap((g) => Object.values(g)).filter((r) => !served.has(`${r.app} ${r.path}`)).map((r) => `${r.app} ${r.path}`);
    },
  };
}
