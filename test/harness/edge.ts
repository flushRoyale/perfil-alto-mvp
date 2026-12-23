// Test edge (§21.1 pieces of createTestPlatform owned by stage A3): a migrated BO-B plane and control plane on one
// FakeClock, FieldCrypto routed by plane, AuditService, a foundation-bound EventBus, recording JobsService and
// AlertService, the memory outbox, and createEdge() (listeners as in-process Hono apps; real listeners on port 0
// when a test needs TLS). Stage A4's createTestPlatform builds on this.
import type { ObjectStore } from '../../src/contracts/adapters.ts';
import type { AuditActionDef, ModuleManifest, NotificationTemplate, ScopedDataProvider } from '../../src/contracts/module.ts';
import type { ApiRouteDef } from '../../src/contracts/http.ts';
import type { AlertService, ControlPlaneHandle, PlaneHandle } from '../../src/contracts/platform.ts';
import { createActionRegistry, createAuditService, type PlatformAuditService } from '../../src/platform/audit/index.ts';
import { loadConfig, type AppConfig } from '../../src/platform/config/index.ts';
import { createPlaneRegistry } from '../../src/platform/config/planes.ts';
import type { ConfigOverrides } from '../../src/platform/config/schema.ts';
import { createEventBus } from '../../src/platform/events/bus.ts';
import { createEdge, type Edge, type EdgeTls } from '../../src/platform/http/edge.tsx';
import type { HttpApp } from '../../src/platform/http/app.ts';
import { nullLogger } from '../../src/platform/logging/index.ts';
import { MemoryOutbox } from '../../src/platform/notify/outbox.ts';
import type { PlatformFieldCrypto } from '../../src/platform/crypto/field.ts';
import { MODULE_KEYS } from '../../src/contracts/vocab.ts';
import { FakeClock } from './clock.ts';
import { REPO_ROOT } from './db.ts';
import { TestBrowser, type BrowserOptions } from './http.ts';
import { openTestPlane, planeCrypto, type TestPlane } from './plane.ts';

export interface RaisedAlert { rule: string; severity: string; dedupeKey: string; subject: Record<string, string> }

export interface TestEdge {
  clock: FakeClock;
  bob: TestPlane;
  ctl: TestPlane;
  plane: PlaneHandle;
  control: ControlPlaneHandle;
  crypto: PlatformFieldCrypto;
  config: AppConfig;
  audit: PlatformAuditService;
  outbox: MemoryOutbox;
  alerts: RaisedAlert[];
  kicks: string[];
  edge: Edge;
  /** A cookie-jar browser on one listener app (in-process). */
  browser(kind: 'web' | 'partner' | 'console' | 'api', o?: Partial<BrowserOptions>): TestBrowser;
  /** One notify.dispatch pass on the web plane. */
  runNotify(): ReturnType<Edge['notifyDispatcher']['runOnce']>;
  close(): Promise<void>;
}

export interface TestEdgeOptions {
  /** Lender API routes and scoped-data providers as if declared by the lender / data modules. */
  apiRoutes?: readonly ApiRouteDef[];
  providers?: { key: (typeof MODULE_KEYS)[number]; providers: readonly ScopedDataProvider[] }[];
  /** Extra audit actions / templates as if declared by module manifests. */
  auditActions?: { key: (typeof MODULE_KEYS)[number]; actions: readonly AuditActionDef[] }[];
  templates?: { key: (typeof MODULE_KEYS)[number]; templates: readonly NotificationTemplate[] }[];
  config?: ConfigOverrides;
  startAt?: string;
  /** platform + services for scoped-data providers (stage A4 provides the real ones). */
  readContext?: () => { platform: never; services: never };
  /** TLS material (default none: no api listener, no webhook transport). */
  tls?: EdgeTls | null;
}

const stubObjects = {} as ObjectStore;

export async function openTestEdge(o: TestEdgeOptions = {}): Promise<TestEdge> {
  const clock = new FakeClock(o.startAt ?? '2026-10-12T14:00:00.000Z');
  const bob = await openTestPlane({ clock });
  const ctl = await openTestPlane({ plane: 'control', clock });
  const crypto = planeCrypto([bob, ctl]);
  const config = loadConfig({ env: { NODE_ENV: 'test' }, rootDir: REPO_ROOT, argv: [], overrides: { pinArgon2Profile: 'test', ...(o.config ?? {}) } });
  const manifests: ModuleManifest[] = MODULE_KEYS.map((key) => ({
    key, title: key, specRefs: ['test'], routes: {},
    auditActions: o.auditActions?.find((a) => a.key === key)?.actions ?? [],
    notificationTemplates: o.templates?.find((t) => t.key === key)?.templates ?? [],
    ...(key === 'lender' && o.apiRoutes ? { apiRoutes: o.apiRoutes } : {}),
    scopedDataProviders: o.providers?.find((p) => p.key === key)?.providers ?? [],
  }));
  const audit = createAuditService({ registry: createActionRegistry(manifests), crypto, clock, ids: bob.ids, dbFor: (p) => (p === 'control' ? ctl.db : bob.db) });
  const kicks: string[] = [];
  const jobs = { kick: (n: string) => { kicks.push(n); } };
  const events = createEventBus({ jobs, ids: bob.ids }).forProducer('foundation');
  const alerts: RaisedAlert[] = [];
  const alertService: Pick<AlertService, 'raise'> = { raise: async (a) => { alerts.push({ rule: a.rule, severity: a.severity, dedupeKey: a.dedupeKey, subject: { ...a.subject } }); } };
  const plane: PlaneHandle = { id: 'BO-B', db: bob.db, kms: bob.kms, objects: stubObjects };
  const control: ControlPlaneHandle = { id: 'control', db: ctl.db, kms: ctl.kms, objects: stubObjects };
  const outbox = new MemoryOutbox();
  const edge = createEdge({
    config, clock, log: nullLogger, ids: bob.ids, planes: createPlaneRegistry([plane], 'BO-B'), control,
    crypto, audit, events, jobs, manifests, alerts: alertService, outbox, jsonlOutbox: false,
    ...(o.readContext ? { readContext: o.readContext } : {}), tls: o.tls ?? null,
  });
  return {
    clock, bob, ctl, plane, control, crypto, config, audit, outbox, alerts, kicks, edge,
    browser: (kind, bo = {}) => {
      const h = (edge.apps as Readonly<Record<string, HttpApp | undefined>>)[kind];
      if (!h) throw new Error(`no ${kind} app`);
      return new TestBrowser(h.app, { origin: edge.origins[kind], ...bo });
    },
    runNotify: () => edge.notifyDispatcher.runOnce(plane),
    close: async () => { await bob.close(); await ctl.close(); },
  };
}
