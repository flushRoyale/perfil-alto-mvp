// createPlatform (§3.6 steps 4-8, §20.2, §24.1): assembles PlatformServices from the opened planes, builds the edge
// (listeners, notify, borrower/org auth, API gateway, webhooks), the shared engines (alerts, settings, reference,
// legal, reviews, fraud, gates, uploads, lender access, data rights), one ModuleContext per module (events bound to
// the module as producer, system() bound to its allowlist), the service registry (real factories; fakes only in
// tests), the scheduler with every job and one event dispatcher per data plane; then it mounts every route and
// validates every manifest contribution. `problems` lists what refuses boot; `start()` opens the listeners and starts
// the scheduler (its first pass is the boot catch-up). main.ts and test/harness/createTestPlatform.ts both use it.
import path from 'node:path';
import type { GeoIp, Kms, MessagingProvider, ObjectStore, SiemSink } from '../../contracts/adapters.ts';
import type { AppKind, PageRouteMeta } from '../../contracts/http.ts';
import type { EventHandlerDef, JobDef, ModuleContext, ModuleManifest, RouteBuilder, RouteRegistrar, ScopedDataProvider } from '../../contracts/module.ts';
import type { ControlPlaneHandle, PlaneHandle, PlaneRegistry, PlatformServices } from '../../contracts/platform.ts';
import type { PlaneId, Uuid } from '../../contracts/primitives.ts';
import type { RouteDef } from '../../contracts/routes.ts';
import type { Services } from '../../contracts/services.ts';
import type { ModuleKey, OrgRole, ScopeType } from '../../contracts/vocab.ts';
import { bindAlertRuleRunner, createAlertRuleRunner, createAlertService, jsonlSiemSink, type AlertRuleRunner, type PlatformAlertService } from '../alerts/index.ts';
import { createAccessLogService, createActionRegistry, createAuditService, type PlatformAuditService } from '../audit/index.ts';
import type { PlatformClock } from '../clock/index.ts';
import { BootRefusalError } from '../config/load.ts';
import { createPlaneRegistry } from '../config/planes.ts';
import type { AppConfig } from '../config/schema.ts';
import type { PlatformFieldCrypto } from '../crypto/field.ts';
import { createDataRights } from '../dataRights/index.ts';
import type { PlaneName, PlatformDb } from '../db/db.ts';
import { sql } from '../db/sql.ts';
import { createDispatcher, createEventBus, type Dispatcher, type PlatformEventBus } from '../events/index.ts';
import { createGatesService, type PlatformGatesService } from '../gates/index.ts';
import { RouteRegistrationError } from '../http/inventory.ts';
import { createEdge, type Edge, type EdgeTls } from '../http/edge.tsx';
import type { HttpApp } from '../http/app.ts';
import { mount, validationMiddleware } from '../http/routeBuilder.ts';
import type { RunningListener } from '../http/listeners.ts';
import { createIdService, type PlatformIdService } from '../ids/index.ts';
import { foundationJobs, Scheduler, type FoundationJobDeps } from '../jobs/index.ts';
import { createLegalTextService, type PlatformLegalTextService } from '../legal/index.ts';
import { createLenderAccess } from '../lender-access/index.ts';
import type { PlatformLogger } from '../logging/index.ts';
import type { OutboxSink } from '../notify/index.ts';
import { registerOrgStatic, registerWebFoundationRoutes } from '../pwa/index.ts';
import { createReferenceDataService, loadReferenceContent, type PlatformReferenceDataService } from '../reference/index.ts';
import { QUEUE_OWNERS, createFraudFlagService, createReviewService, type PlatformReviewService } from '../reviews/index.ts';
import { createSettingsService, type PlatformSettingsService } from '../settings/index.ts';
import { systemTxFor } from '../system/index.ts';
import { configureUi } from '../ui/layouts.tsx';
import { createUploads, type PlatformUploadService } from '../uploads/index.ts';
import type { WebhookTransport } from '../webhooks/index.ts';
import { registerDevtools } from '../devtools/index.tsx';
import { manifestProblems } from './manifests.ts';
import { createServiceRegistry, type ServiceRegistry } from './services.ts';

export interface PlatformPlane { id: PlaneId; db: PlatformDb; kms: Kms; objects: ObjectStore }

export interface CreatePlatformOptions {
  config: AppConfig;
  clock: PlatformClock;
  log: PlatformLogger;
  /** Enabled data planes, opened and migrated (the web plane among them). */
  dataPlanes: readonly PlatformPlane[];
  control: { db: PlatformDb; kms: Kms; objects: ObjectStore };
  crypto: PlatformFieldCrypto;
  manifests: readonly ModuleManifest[];
  /** Tests only (NODE_ENV=test): services used instead of their owners' factories (the fakes). */
  serviceOverrides?: Partial<Services>;
  tls?: EdgeTls | null;
  provider?: MessagingProvider & { drainReceipts?: () => { providerRef: string; status: 'delivered' | 'failed' }[] };
  outbox?: OutboxSink;
  jsonlOutbox?: boolean;
  webhookTransport?: WebhookTransport;
  siem?: SiemSink;
  geoip?: GeoIp;
  /** Backup jobs (main.ts); omitted in tests. */
  backup?: FoundationJobDeps['backup'];
  /** Load content/legal + content/reference at boot (default true). */
  loadContent?: boolean;
}

export interface Platform {
  config: AppConfig;
  clock: PlatformClock;
  log: PlatformLogger;
  /** Foundation-bound PlatformServices (events as producer 'foundation'). */
  platform: PlatformServices;
  services: Services;
  serviceStatus: ServiceRegistry['status'];
  contexts: ReadonlyMap<ModuleKey, ModuleContext>;
  manifests: readonly ModuleManifest[];
  planes: PlaneRegistry;
  control: ControlPlaneHandle;
  edge: Edge;
  scheduler: Scheduler;
  dispatchers: ReadonlyMap<PlaneId, Dispatcher>;
  ids: PlatformIdService;
  bus: PlatformEventBus;
  audit: PlatformAuditService;
  alerts: PlatformAlertService;
  alertRules: AlertRuleRunner;
  settings: PlatformSettingsService;
  gates: PlatformGatesService;
  reviews: PlatformReviewService;
  reference: PlatformReferenceDataService;
  legal: PlatformLegalTextService;
  uploads: PlatformUploadService;
  /** Everything that refuses boot (manifest validation, route registration, content, fakes outside tests). */
  problems: readonly string[];
  unservedRoutes(): string[];
  /** Listeners + scheduler. */
  start(o?: { ports?: Partial<Record<AppKind | 'httpRedirect', number>>; kinds?: readonly AppKind[]; scheduler?: boolean }): Promise<RunningListener[]>;
  stop(): Promise<void>;
}

/** A RouteBuilder for a module's devtools pages, mounted under /m/<key>/ on the devtools listener (§22.6). */
function devtoolsBuilder(h: HttpApp, key: ModuleKey): RouteBuilder {
  const add = (method: 'GET' | 'POST' | 'PATCH' | 'HEAD', route: RouteDef, meta: PageRouteMeta, handlers: Parameters<RouteBuilder['get']>[2][]): void => {
    if (route.app !== 'devtools' || route.owner !== key || !route.path.startsWith(`/m/${key}/`) || route.path.includes('..')) {
      throw new RouteRegistrationError(`devtools route ${route.path} must be { app: 'devtools', owner: '${key}', path: '/m/${key}/…' }`);
    }
    if (handlers.length === 0) throw new RouteRegistrationError(`${route.path}: no handler`);
    h.inventory.add({ app: 'devtools', method, path: route.path, owner: key, guard: 'devtools' });
    mount(h.app, method, route.path, [...(h.csrf ? [h.csrf] : []), validationMiddleware(meta, route.path), ...handlers]);
  };
  return {
    get: (route, meta, ...hs) => add('GET', route, meta, hs),
    post: (route, meta, ...hs) => add('POST', route, meta, hs),
    patch: (route, meta, ...hs) => add('PATCH', route, meta, hs),
    head: (route, meta, ...hs) => add('HEAD', route, meta, hs),
    static: () => { throw new RouteRegistrationError('devtools pages have no static files'); },
  };
}

export async function createPlatform(o: CreatePlatformOptions): Promise<Platform> {
  const { config, clock, log } = o;
  const problems: string[] = [];
  configureUi({ launchMode: config.launchMode });
  const handles: PlaneHandle[] = o.dataPlanes.map((p) => ({ id: p.id, db: p.db, kms: p.kms, objects: p.objects }));
  const planes = createPlaneRegistry(handles, config.webPlane);
  const control: ControlPlaneHandle = { id: 'control', db: o.control.db, kms: o.control.kms, objects: o.control.objects };
  const web = planes.webPlane();
  const ids = createIdService({ clock, kms: web.kms });
  const dbOf = (p: PlaneName): PlatformDb => (p === 'control' ? o.control.db : (o.dataPlanes.find((x) => x.id === p)?.db ?? (() => { throw new Error(`no plane ${p}`); })()));

  problems.push(...manifestProblems(o.manifests));
  if (o.serviceOverrides && Object.keys(o.serviceOverrides).length > 0 && config.nodeEnv !== 'test') {
    problems.push('fake services are only allowed with NODE_ENV=test (§20.10)');
  }

  let registry;
  try { registry = createActionRegistry(o.manifests); } catch (e) { throw new BootRefusalError([e instanceof Error ? e.message : String(e)]); }
  const audit = createAuditService({ registry, crypto: o.crypto, clock, ids, dbFor: dbOf, log });
  const accessLog = createAccessLogService({ registry });

  // late-bound pieces (built below; closures read them at call time)
  let edge: Edge | null = null;
  let platform: PlatformServices | null = null;
  let services: Services | null = null;
  const ctxNow = (): { platform: PlatformServices; services: Services } => {
    if (!platform || !services) throw new Error('platform is still being assembled');
    return { platform, services };
  };

  const siem = o.siem ?? jsonlSiemSink(path.join(config.varDir, 'siem'));
  const alerts = createAlertService({
    control, clock, ids, siem, log, orgMail: () => edge?.notify ?? null, consoleOrigin: () => edge?.origins.console ?? config.origins.console,
    audit: () => audit,
  });
  const scheduler = new Scheduler({
    clock, log, planes: () => handles, control, extras: () => ctxNow(), alerts,
    onFailure: async (r) => {
      await audit.appendDetached(r.plane === 'control' ? 'control' : r.plane, { action: 'job.failed', outcome: 'failure', actor: { type: 'system' },
        details: { job: r.job, run_key: r.runKey.replace(/[^A-Za-z0-9_.:/#-]/g, '_').slice(0, 80), attempt: r.attempt ?? 0, error_code: (r.error ?? 'error').slice(0, 40) } });
    },
  });
  const bus = createEventBus({ jobs: scheduler, ids });
  const foundationEvents = bus.forProducer('foundation');
  const settings = createSettingsService({
    control, clock, ids, log, audit: () => audit, orgMail: () => edge?.notify ?? null,
    consoleOrigin: () => edge?.origins.console ?? config.origins.console, partnerOrigin: () => edge?.origins.partner ?? config.origins.partner,
    alerts: () => alerts,
  });
  const reference = createReferenceDataService({ db: web.db, rootDir: config.rootDir, clock, log });
  const legal = createLegalTextService({ db: web.db, rootDir: config.rootDir, clock, ids });
  const reviewHandlers = o.manifests.flatMap((m) => (m.reviewHandlers ?? []).map((h) => ({ owner: m.key, h })));
  const reviews = createReviewService({
    planes: () => planes, clock, ids, audit, events: foundationEvents, reference: () => reference,
    handlers: () => reviewHandlers.map((x) => x.h), context: ctxNow, log,
  });
  const fraud = createFraudFlagService({ planes: () => planes, clock, ids, events: foundationEvents, reviews, audit });
  const gates = createGatesService({
    control, clock, ids, crypto: o.crypto, audit: () => audit, log,
    gateChecks: () => o.manifests.flatMap((m) => (m.gateChecks ?? []).map((check) => ({ owner: m.key, check }))),
    context: () => ctxNow() as { platform: PlatformServices; services: never },
  });

  try {
    edge = createEdge({
      config, clock, log, ids, planes, control, crypto: o.crypto, audit, events: foundationEvents, jobs: scheduler, manifests: o.manifests,
      alerts, fraud, readContext: ctxNow, contingency: () => settings.get('ops.mode') === 'contingency',
      ...(o.tls !== undefined ? { tls: o.tls } : {}), ...(o.provider ? { provider: o.provider } : {}), ...(o.outbox ? { outbox: o.outbox } : {}),
      ...(o.jsonlOutbox !== undefined ? { jsonlOutbox: o.jsonlOutbox } : {}), ...(o.webhookTransport ? { webhookTransport: o.webhookTransport } : {}),
      ...(o.geoip ? { geoip: o.geoip } : {}),
    });
  } catch (e) {
    throw new BootRefusalError([`edge assembly: ${e instanceof Error ? e.message : String(e)}`]);
  }
  const e = edge;

  // shared engines that need the edge
  const uploads = createUploads({ plane: () => planes.webPlane(), crypto: o.crypto, clock, ids, audit, log });
  const providers = new Map<ScopeType, ScopedDataProvider>();
  for (const m of o.manifests) for (const p of m.scopedDataProviders ?? []) providers.set(p.scopeType, p);
  const lenderAccess = createLenderAccess({
    planes: () => planes, control, clock, ids, audit, reference: () => reference, providers: (t) => providers.get(t), context: ctxNow,
    defaultOfficerScope: config.defaults.officerScope,
  });
  const dataRights = createDataRights(o.manifests);

  const base: PlatformServices = {
    config: { launchMode: config.launchMode, get webOrigin() { return e.origins.web; }, get partnerOrigin() { return e.origins.partner; },
      get consoleOrigin() { return e.origins.console; }, get apiBaseUrl() { return e.origins.api; } } as PlatformServices['config'],
    planes, control, clock, ids, log, crypto: o.crypto, audit, accessLog,
    notify: e.notify, events: foundationEvents, jobs: scheduler, uploads: uploads.service,
    reviews, fraud, alerts, settings, gates, legal, reference,
    borrowerAuth: e.borrowerAuth.service, orgAuth: e.orgAuth.service, lenderAccess, dataRights,
    system: systemTxFor('foundation', { planes: () => planes, requestId: () => ids.requestId() }),
  };
  platform = base;
  const alertRules = createAlertRuleRunner({
    rules: () => o.manifests.flatMap((m) => (m.alertRules ?? []).map((rule) => ({ owner: m.key, rule }))),
    planes: () => handles, control, alerts, setting: (k) => settings.get(k), platform: () => base, log,
  });
  bindAlertRuleRunner(base, alertRules);

  // module contexts: module-bound platform (producer + system allowlist), the module's config subtree
  const contexts = new Map<ModuleKey, ModuleContext>();
  const registryOfServices = createServiceRegistry({
    manifests: o.manifests,
    contextFor: (k) => contexts.get(k) as ModuleContext,
    ...(o.serviceOverrides ? { overrides: o.serviceOverrides } : {}),
  });
  services = registryOfServices.services;
  for (const m of o.manifests) {
    const mp: PlatformServices = { ...base, log: log.child({ module: m.key }), events: bus.forProducer(m.key),
      system: systemTxFor(m.key, { planes: () => planes, requestId: () => ids.requestId() }) };
    bindAlertRuleRunner(mp, alertRules);
    contexts.set(m.key, { key: m.key, platform: mp, services, log: log.child({ module: m.key }), config: config.modules[m.key] });
  }
  const ctxOf = (k: ModuleKey): ModuleContext => contexts.get(k) as ModuleContext;

  // two-person invites approved through SettingsService (§6.2 step 1)
  settings.onApplied('org_user.role_grant', async (req) => {
    const p = req.payload as { org_id: string; email: string; roles: OrgRole[]; branch_id?: string | null };
    await control.db.withRole('ctl_system', { request_id: ids.requestId(), job: 'settings.role_grant' }, async (tx) => {
      const r = await tx.one<{ requested_by: Uuid }>(sql`SELECT requested_by FROM settings_change_requests WHERE id = ${req.id}`);
      await e.orgAuth.service.createInvite(tx, { orgId: p.org_id as never, email: p.email, roles: p.roles, branchId: (p.branch_id ?? null) as Uuid | null,
        createdBy: r.requested_by as never });
    });
  });

  // routes: foundation first (edge auth routes are already in), then the modules
  const tryMount = (what: string, fn: () => void): void => {
    try { fn(); } catch (err) {
      if (err instanceof RouteRegistrationError) problems.push(`${what}: ${err.message}`);
      else throw err;
    }
  };
  tryMount('foundation uploads', () => uploads.registerRoutes(e.apps.web.routes('foundation')));
  tryMount('foundation public routes', () => registerWebFoundationRoutes(e.apps.web.routes('foundation'), {
    rootDir: config.rootDir,
    ledgerPlanes: () => [...o.dataPlanes.map((p) => ({ name: p.id as PlaneName, db: p.db, kms: p.kms })), { name: 'control' as const, db: o.control.db, kms: o.control.kms }],
  }));
  for (const h of [e.apps.partner, e.apps.console, ...(e.apps.devtools ? [e.apps.devtools] : [])]) tryMount(`${h.kind} static`, () => registerOrgStatic(h, config.rootDir));
  for (const m of o.manifests) {
    for (const kind of ['web', 'partner', 'console'] as const) {
      const reg: RouteRegistrar | undefined = m.routes[kind];
      if (reg) tryMount(`${m.key} ${kind} routes`, () => reg(e.apps[kind].routes(m.key), ctxOf(m.key)));
    }
  }
  for (const { owner, h } of reviewHandlers) {
    const reg = h.assets;
    if (reg) tryMount(`${owner} review assets`, () => reg(e.apps.console.routes(QUEUE_OWNERS[h.queue]), ctxOf(owner)));
  }
  if (e.apps.devtools) {
    const dt = e.apps.devtools;
    tryMount('foundation devtools', () => registerDevtools(dt, {
      clock, scheduler, webPlane: () => planes.webPlane(), outboxFile: path.join(config.varDir, web.id.toLowerCase(), 'outbox.jsonl'),
      varDir: config.varDir, webOrigin: () => e.origins.web, provider: e.provider, webApp: e.apps.web, launchMode: config.launchMode,
    }));
    for (const m of o.manifests) {
      const reg = m.devtools;
      if (reg) tryMount(`${m.key} devtools`, () => reg(devtoolsBuilder(dt, m.key), ctxOf(m.key)));
    }
  }

  // jobs: foundation + edge + modules (module jobs and handlers see their own module-bound context)
  const dispatchers = new Map<PlaneId, Dispatcher>();
  const wrapJob = (key: ModuleKey, j: JobDef): JobDef => ({
    ...j, run: (ctx) => j.run({ ...ctx, platform: ctxOf(key).platform, services: ctxOf(key).services, log: ctxOf(key).log }),
  });
  const moduleHandlers: EventHandlerDef[] = o.manifests.flatMap((m) => (m.eventHandlers ?? []).map((h): EventHandlerDef => ({
    ...h, handle: (ev, ctx) => h.handle(ev as never, { ...ctx, platform: ctxOf(m.key).platform, services: ctxOf(m.key).services, log: ctxOf(m.key).log }),
  })));
  const jobs: JobDef[] = [
    ...foundationJobs({
      crypto: o.crypto, clock, ids, alerts, dispatcherFor: (p) => dispatchers.get(p.id) as Dispatcher,
      allPlanes: () => [...o.dataPlanes.map((p) => ({ name: p.id as PlaneName, kms: p.kms })), { name: 'control' as const, kms: o.control.kms }],
      ...(o.backup ? { backup: o.backup } : {}),
    }),
    ...e.jobs(),
    ...o.manifests.flatMap((m) => (m.jobs ?? []).map((j) => wrapJob(m.key, j))),
  ];
  for (const j of jobs) {
    try { scheduler.register(j); } catch (err) { problems.push(`job ${j.name}: ${err instanceof Error ? err.message : String(err)}`); }
  }
  for (const p of handles) {
    dispatchers.set(p.id, createDispatcher({
      db: p.db, plane: p.id, handlers: () => [...moduleHandlers, ...scheduler.eventJobHandlers()],
      contextFor: () => ({ platform: base, services: registryOfServices.services, log }), clock, log, alerts,
    }));
  }

  // content + caches (§3.6 step 4)
  if (o.loadContent ?? true) {
    try {
      const r = await loadReferenceContent(web.db, { rootDir: config.rootDir, plane: web.id, ids, clock });
      if (r.benchmarks || r.shocks) log.info('boot.reference_loaded', { benchmarks: r.benchmarks, shocks: r.shocks });
    } catch (err) { problems.push(`reference content: ${err instanceof Error ? err.message : String(err)}`); }
    try {
      const r = await legal.load();
      if (r.inserted) log.info('boot.legal_loaded', { inserted: r.inserted });
    } catch (err) { problems.push(`legal content: ${err instanceof Error ? err.message : String(err)}`); }
  }
  await reference.load();
  await settings.load();

  let listeners: RunningListener[] = [];
  return {
    config, clock, log, platform: base, services: registryOfServices.services, serviceStatus: registryOfServices.status, contexts, manifests: o.manifests, planes, control,
    edge: e, scheduler, dispatchers, ids, bus, audit, alerts, alertRules, settings, gates, reviews, reference, legal, uploads: uploads.service,
    problems,
    unservedRoutes: () => e.unservedRoutes(),
    async start(so = {}) {
      listeners = await e.listen({ ...(so.ports ? { ports: so.ports } : {}), ...(so.kinds ? { kinds: so.kinds } : {}) });
      if (so.scheduler ?? true) scheduler.start();
      return listeners;
    },
    async stop() {
      await scheduler.stop();
      for (const l of listeners) await l.close().catch(() => {});
      listeners = [];
      await alerts.flush();
    },
  };
}
