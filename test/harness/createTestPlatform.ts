// createTestPlatform (§21.1, §24.1 item 17): the whole platform of src/main.ts on in-memory PGlite planes (migrated
// snapshots), one FakeClock, deterministic keys, a memory outbox and SIEM, the real createPlatform assembly (edge,
// engines, scheduler, dispatchers, module contexts), fakes for every service whose owner is not under test, the
// platform-level persona seed (tools/seed.ts) plus the active modules' seed hooks, and clients:
//   const t = await createTestPlatform({ modules: ['consent'], fakes: 'others' });
//   const juana = await t.asBorrower('juana');           // cookie-jar client with a live session on her own device
//   const ana = await t.asOrgUser('ana');                // real invite flow + software passkey (UV)
//   const api = t.apiClient('bancoaPilot');            // mTLS cert + RFC 9421 signer, in-process
//   await t.runJobs(); await t.drainEvents(); t.clock.advance('24h');
// Modules outside `modules` are replaced by their stub manifest (their code is never imported).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { createFakeServices, type FakeServices } from '../../src/contracts/fakes/index.ts';
import type { AppKind, BorrowerCtx } from '../../src/contracts/http.ts';
import type { ModuleContext, ModuleManifest } from '../../src/contracts/module.ts';
import { DEV_PIN, PERSONAS, type BorrowerPersonaKey, type OrgPersonaKey } from '../../src/contracts/personas.ts';
import type { ControlPlaneHandle, DbRole, PlaneHandle, PlatformServices, Tx } from '../../src/contracts/platform.ts';
import type { BorrowerId, CertificateId, ConsentId, DocumentId, PlaneId, Uuid } from '../../src/contracts/primitives.ts';
import { SERVICE_OWNERS, type Services } from '../../src/contracts/services.ts';
import { MODULE_KEYS, type ModuleKey } from '../../src/contracts/vocab.ts';
import { createPlatform, type Platform } from '../../src/platform/assembly/createPlatform.tsx';
import { MemorySiemSink } from '../../src/platform/alerts/siem.ts';
import { uaFamily } from '../../src/platform/auth/borrower/deps.ts';
import { loadConfig, type AppConfig } from '../../src/platform/config/index.ts';
import type { ConfigOverrides, DataPlaneConfig } from '../../src/platform/config/schema.ts';
import { hashPin } from '../../src/platform/crypto/pin.ts';
import { sha256 } from '../../src/platform/crypto/hash.ts';
import { sql } from '../../src/platform/db/sql.ts';
import type { PlaneName } from '../../src/platform/db/db.ts';
import type { RunReport } from '../../src/platform/jobs/scheduler.ts';
import type { RunningListener } from '../../src/platform/http/listeners.ts';
import { nullLogger, type PlatformLogger } from '../../src/platform/logging/index.ts';
import { MemoryOutbox } from '../../src/platform/notify/outbox.ts';
import { LocalObjectStore } from '../../src/platform/objects/index.ts';
import type { WebhookTransport } from '../../src/platform/webhooks/index.ts';
import { seedPlatform, type SeededApiClientKeys } from '../../tools/seed.ts';
import { TestApiClient } from './apiClient.ts';
import { testCerts } from './certs.ts';
import { FakeClock } from './clock.ts';
import type { ContractActor, ContractEnv } from './contracts/env.ts';
import { adminSql, REPO_ROOT } from './db.ts';
import { TestBrowser } from './http.ts';
import { orgUser } from './org.ts';
import { openTestPlane, planeCrypto, type TestPlane } from './plane.ts';
import { SoftwareAuthenticator, hiddenValue, optionsFromHtml, type CreationOptionsJSON, type RequestOptionsJSON } from './webauthn.ts';

export interface TestPlatformOptions {
  modules: readonly ModuleKey[] | 'all';
  /** 'others': fakes for every service whose owner is not in `modules` (default); 'none': missing services throw ServiceUnavailableError. */
  fakes?: 'others' | 'none';
  /** Default ['BO-B']; nn03 adds 'BO-A'. */
  planes?: readonly PlaneId[];
  /** Default 'personas' (§22.2). */
  seed?: 'personas' | 'none';
  /** Default 'dev'. 'pilot' only relabels the config (banner, refusal checks); the DB keeps following the fake clock. */
  launchMode?: 'dev' | 'staging' | 'pilot';
  /** Fake clock start, default '2026-10-12T14:00:00.000Z' (10:00 La Paz). */
  startAt?: string;
  /** Real listeners on port 0 (default web, partner, console, api); [] = none (clients stay in-process either way). */
  listeners?: readonly AppKind[];
  config?: ConfigOverrides;
  /** Foundation tests only: replace the manifests (e.g. a fake module). */
  manifests?: readonly ModuleManifest[];
  log?: PlatformLogger;
}

export interface BorrowerClient {
  persona: BorrowerPersonaKey;
  borrowerId: BorrowerId;
  browser: TestBrowser;
  deviceId: Uuid;
  sessionId: Uuid;
  /** app_borrower claims of this session (withRole in tests). */
  claims(extra?: { step_up_id?: Uuid; pin_proof_id?: Uuid }): ReturnType<BorrowerCtx['claims']>;
  /** A completed PIN+OTP step-up for `action` bound to this session/device and `actionHashHex` (what /s/confirmar leaves). */
  stepUp(action: string, actionHashHex: string): Promise<Uuid>;
  /** A fresh single-use PIN proof (as pin.verify with DEV_PIN leaves it). */
  pinProof(purpose: 'consent.revoke' | 'step_up' | 'pin.change' | 'deletion.cancel'): Promise<Uuid>;
}

export interface OrgClient {
  persona: OrgPersonaKey;
  browser: TestBrowser;
  authenticator: SoftwareAuthenticator;
  /** Logs in again with the passkey (`uv: false` ⇒ the platform rejects it; `reauth` ⇒ fresh assertion). */
  login(o?: { uv?: boolean; reauth?: boolean }): Promise<{ status: number; text: string }>;
}

export interface TestPlatform {
  p: Platform;
  clock: FakeClock;
  config: AppConfig;
  platform: PlatformServices;
  services: Services;
  fakes: FakeServices | null;
  plane: PlaneHandle;
  control: ControlPlaneHandle;
  planes: readonly TestPlane[];
  outbox: MemoryOutbox;
  siem: MemorySiemSink;
  webhooks: { sent: { url: string; body: string }[] };
  listeners: RunningListener[];
  apiKeys: SeededApiClientKeys | null;
  context(key: ModuleKey): ModuleContext;
  /** One deterministic scheduler pass; `names` runs those jobs now; `until` moves the clock there first (cron catch-up). */
  runJobs(o?: { names?: readonly string[]; until?: string }): Promise<RunReport[]>;
  /** Dispatches every pending domain event on every plane (until none is left). */
  drainEvents(): Promise<number>;
  /** One notify.dispatch pass on the web plane (SMS fallback needs a second pass). */
  runNotify(): Promise<unknown>;
  /** Admin SQL (superuser, bypasses RLS) on a plane: tests and the harness only. */
  sql(plane: PlaneName, text: string, values?: readonly unknown[]): Promise<Record<string, unknown>[]>;
  browser(kind: Exclude<AppKind, 'api'>): TestBrowser;
  asBorrower(persona: BorrowerPersonaKey, o?: { device?: 'own' | 'new' | 'staff' }): Promise<BorrowerClient>;
  asOrgUser(persona: OrgPersonaKey, o?: { uv?: boolean }): Promise<OrgClient>;
  apiClient(kind?: 'bancoaPilot' | 'rogue' | 'expired'): TestApiClient;
  /** Contract environment over the real services (Phase B owners run test/harness/contracts/<service>.contract.ts with it). */
  contractEnv<K extends keyof Services>(key: K): ContractEnv<Services[K]>;
  close(): Promise<void>;
}

const stubManifest = (key: ModuleKey): ModuleManifest => ({ key, title: `${key} (stub)`, specRefs: ['test stub'], routes: {} });

async function loadManifests(modules: TestPlatformOptions['modules']): Promise<ModuleManifest[]> {
  const out: ModuleManifest[] = [];
  for (const key of MODULE_KEYS) {
    if (modules === 'all' || modules.includes(key)) {
      const mod = (await import(`../../src/modules/${key}/index.ts`)) as { manifest: ModuleManifest };
      out.push(mod.manifest);
    } else out.push(stubManifest(key));
  }
  return out;
}

function planeTable(ids: readonly PlaneId[]): DataPlaneConfig[] {
  return (['BO-B', 'BO-A', 'PY-B'] as const).map((id) => {
    const on = ids.includes(id);
    const slug = id.toLowerCase();
    return { id, country: id.startsWith('PY') ? 'PY' : 'BO', profile: id.endsWith('A') ? 'A' : 'B', enabled: on,
      ...(on ? { dbDir: `$VAR/data/${slug}/pg`, objectsDir: `$VAR/data/${slug}/objects`, vaultDir: `$VAULT/${slug}` } : {}) } as DataPlaneConfig;
  });
}

/** A recording webhook transport (no network): every delivery succeeds. */
function recordingTransport(sent: { url: string; body: string }[]): WebhookTransport {
  return { async deliver(d) { sent.push({ url: d.url, body: Buffer.from(d.body).toString('utf8') }); return { status: 200 }; } };
}

export async function createTestPlatform(o: TestPlatformOptions): Promise<TestPlatform> {
  const clock = new FakeClock(o.startAt ?? '2026-10-12T14:00:00.000Z');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-tp-'));
  fs.chmodSync(tmp, 0o700);
  const launchMode = o.launchMode ?? 'dev';
  const planeIds = o.planes ?? ['BO-B'];
  const certs = testCerts();
  let config = loadConfig({ env: { NODE_ENV: 'test' }, rootDir: REPO_ROOT, argv: [], overrides: {
    varDir: tmp, pinArgon2Profile: 'test', launchMode: launchMode === 'pilot' ? 'dev' : launchMode, planes: planeTable(planeIds), ...(o.config ?? {}),
  } });
  if (launchMode === 'pilot') config = { ...config, launchMode: 'pilot', devtools: { enabled: false } };
  const data: TestPlane[] = [];
  for (const id of planeIds) data.push(await openTestPlane({ plane: id, clock }));
  const ctl = await openTestPlane({ plane: 'control', clock });
  const crypto = planeCrypto([...data, ctl], config.webPlane);
  const objectsOf = (name: string): LocalObjectStore => {
    const dir = path.join(tmp, 'objects', name.toLowerCase());
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return new LocalObjectStore({ root: dir, clock });
  };
  const manifests = o.manifests ? [...o.manifests] : await loadManifests(o.modules);
  const active = new Set<ModuleKey>(o.modules === 'all' ? MODULE_KEYS : o.modules);
  const fakes = (o.fakes ?? 'others') === 'others' ? createFakeServices({ seed: 'personas', clock }) : null;
  const overrides: Partial<Services> = {};
  if (fakes) for (const k of Object.keys(SERVICE_OWNERS) as (keyof Services)[]) if (!active.has(SERVICE_OWNERS[k])) (overrides as Record<string, unknown>)[k] = fakes[k];
  const outbox = new MemoryOutbox();
  const siem = new MemorySiemSink();
  const webhooks = { sent: [] as { url: string; body: string }[] };
  const tls = { server: { key: certs.server.keyPem, cert: certs.server.certPem }, lenderClientCa: [certs.ca.certPem] };
  const p = await createPlatform({
    config, clock, log: o.log ?? nullLogger, crypto, manifests, serviceOverrides: overrides,
    dataPlanes: data.map((t) => ({ id: t.plane as PlaneId, db: t.db, kms: t.kms, objects: objectsOf(t.plane) })),
    control: { db: ctl.db, kms: ctl.kms, objects: objectsOf('control') },
    tls, outbox, jsonlOutbox: false, siem, webhookTransport: recordingTransport(webhooks.sent),
  });
  if (p.problems.length) {
    for (const t of [...data, ctl]) await t.close();
    throw new Error(`createTestPlatform: boot problems:\n  ${p.problems.join('\n  ')}`);
  }
  let apiKeys: SeededApiClientKeys | null = null;
  if ((o.seed ?? 'personas') === 'personas') apiKeys = (await seedPlatform(p, { outbox, pki: certs, keysDir: null })).apiClient;
  const wanted = o.listeners ?? (['web', 'partner', 'console', 'api'] as const);
  const listeners = wanted.length ? await p.start({ ports: { web: 0, partner: 0, console: 0, api: 0, devtools: 0 }, kinds: wanted, scheduler: false }) : [];

  const web = p.planes.webPlane();
  const webDb = (data.find((x) => x.plane === web.id) as TestPlane).db;
  const dbOf = (n: PlaneName) => (n === 'control' ? ctl.db : (data.find((x) => x.plane === n) ?? (() => { throw new Error(`no plane ${n}`); })()).db);
  const ua = new TestBrowser({ request: async () => new Response('') }, { origin: 'http://localhost' }).userAgent;
  const authenticators = new Map<OrgPersonaKey, SoftwareAuthenticator>();
  const deviceSecrets = new Map<string, string>();

  // ── persona borrowers (created on demand when no module seed made them: same rows signup writes) ──────────────
  async function ensurePersonaBorrower(k: BorrowerPersonaKey): Promise<void> {
    const b = PERSONAS.borrowers[k];
    const have = await adminSql(webDb, 'SELECT 1 FROM borrowers WHERE id = $1', [b.id]);
    if (have.length) return;
    const borrowerId = b.id as BorrowerId;
    const key = await crypto.prepareBorrowerKey(web.id, borrowerId);
    const hash = await hashPin(DEV_PIN, { borrowerId, pepper: web.kms.pinPepper(), profile: 'test' });
    await web.db.withRole('app_auth', { request_id: 'req_test_persona' }, async (tx) => {
      const phoneEnc = await crypto.sealWithPreparedKey(tx, key, { table: 'borrowers', column: 'phone_enc', rowId: borrowerId, owner: { borrowerId } }, b.phone);
      await tx.execute(sql`INSERT INTO borrowers (id, status, is_synthetic, phone_enc, phone_bidx, onboarding_step, acquisition_channel, created_at, updated_at)
        VALUES (${borrowerId}, 'onboarding', true, ${phoneEnc}, ${crypto.bidxFor(web.id, 'phone', b.phone)}, 'ci_front', 'direct', ${clock.now()}, ${clock.now()})`);
      await crypto.storeBorrowerKey(tx, key);
      await tx.execute(sql`INSERT INTO borrower_credentials (borrower_id, pin_hash, pin_pepper_version, pin_set_at) VALUES (${borrowerId}, ${hash.hash}, ${hash.pepperVersion}, ${clock.now()})`);
    });
    const step = k === 'elena' ? 'ci_front' : k === 'tomas' ? 'ci_back' : 'done';
    const kyc = k === 'luis' || k === 'carmen' ? 'review' : step === 'done' ? 'verified' : 'not_started';
    await adminSql(webDb, `UPDATE borrowers SET status = $2, onboarding_step = $3, kyc_status = $4, kyc_verified_at = CASE WHEN $4 = 'verified' THEN $5::timestamptz END
      WHERE id = $1`, [b.id, step === 'done' ? 'active' : 'onboarding', step, kyc, new Date(clock.now().getTime() - 30 * 86_400_000)]);
  }

  async function deviceFor(k: BorrowerPersonaKey, kind: 'own' | 'new' | 'staff'): Promise<{ id: Uuid; secret: string }> {
    const b = PERSONAS.borrowers[k];
    const tag = `${k}:${kind}`;
    const existing = deviceSecrets.get(tag);
    const now = clock.now();
    if (existing) {
      const r = await adminSql(webDb, 'SELECT id FROM borrower_devices WHERE borrower_id = $1 AND device_hash = $2', [b.id, crypto.bidxFor(web.id, 'device', existing)]);
      if (r[0]) return { id: r[0].id as Uuid, secret: existing };
    }
    const secret = randomBytes(32).toString('base64url');
    const id = p.ids.uuid();
    const first = kind === 'own' && (await adminSql(webDb, 'SELECT 1 FROM borrower_devices WHERE borrower_id = $1 AND first_device', [b.id])).length === 0;
    const bound = first ? new Date(now.getTime() - 2 * 86_400_000) : now;
    const capable = first ? bound : new Date(bound.getTime() + 24 * 3_600_000);
    await adminSql(webDb, `INSERT INTO borrower_devices (id, borrower_id, device_hash, status, first_device, bound_at, consent_capable_at, ua_family, staff_marked, last_seen_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, b.id, crypto.bidxFor(web.id, 'device', secret), first ? 'trusted' : 'cooling_off', first, bound, capable, uaFamily(ua), kind === 'staff', now]);
    deviceSecrets.set(tag, secret);
    return { id, secret };
  }

  const t: TestPlatform = {
    p, clock, config, platform: p.platform, services: p.services, fakes, plane: web, control: p.control, planes: [...data, ctl], outbox, siem, webhooks, listeners, apiKeys,
    context: (key) => p.contexts.get(key) as ModuleContext,
    async runJobs(r = {}) {
      if (r.until) clock.set(r.until);
      if (r.names?.length) {
        const out: RunReport[] = [];
        for (const n of r.names) out.push(...(await p.scheduler.runNow(n)));
        return out;
      }
      return p.scheduler.runDue();
    },
    async drainEvents() {
      let total = 0;
      for (let i = 0; i < 50; i++) {
        let n = 0;
        for (const d of p.dispatchers.values()) n += (await d.dispatch()).delivered;
        total += n;
        if (n === 0) break;
      }
      return total;
    },
    runNotify: () => p.edge.notifyDispatcher.runOnce(web),
    sql: (plane, text, values = []) => adminSql(dbOf(plane), text, values) as Promise<Record<string, unknown>[]>,
    browser(kind) {
      const h = kind === 'devtools' ? p.edge.apps.devtools : p.edge.apps[kind];
      if (!h) throw new Error(`no ${kind} app`);
      return new TestBrowser(h.app, { origin: p.edge.origins[kind] });
    },
    async asBorrower(persona, bo = {}) {
      await ensurePersonaBorrower(persona);
      const b = PERSONAS.borrowers[persona];
      const dev = await deviceFor(persona, bo.device ?? 'own');
      const token = randomBytes(32).toString('base64url');
      const sessionId = p.ids.uuid();
      const now = clock.now();
      await adminSql(webDb, `INSERT INTO borrower_sessions (id, borrower_id, device_id, token_hash, auth_method, created_at, last_seen_at, idle_expires_at, absolute_expires_at, ua_family)
        VALUES ($1, $2, $3, $4, 'pin', $5, $5, $6, $7, $8)`,
        [sessionId, b.id, dev.id, sha256(token), now, new Date(now.getTime() + 15 * 60_000), new Date(now.getTime() + 12 * 3_600_000), uaFamily(ua)]);
      const browser = t.browser('web');
      browser.cookies.set('__Host-pa_dev', dev.secret);
      browser.cookies.set('__Host-pa_sid', token);
      const claims = (extra: { step_up_id?: Uuid; pin_proof_id?: Uuid } = {}) => ({ request_id: 'req_test_borrower', borrower_id: b.id, session_id: sessionId,
        device_id: dev.id, actor_type: 'borrower' as const, ...extra });
      return {
        persona, borrowerId: b.id as BorrowerId, browser, deviceId: dev.id, sessionId, claims,
        async stepUp(action, actionHashHex) {
          const id = p.ids.uuid();
          const at = clock.now();
          await adminSql(webDb, `INSERT INTO step_up_challenges (id, borrower_id, session_id, device_id, action, action_hash, summary_es, return_to, status,
              pin_verified_at, otp_challenge_id, created_at, expires_at, completed_at)
            VALUES ($1, $2, $3, $4, $5, $6, 'Confirmar', '/s/inicio', 'completed', $7, $8, $7, $9, $7)`,
            [id, b.id, sessionId, dev.id, action, Buffer.from(actionHashHex, 'hex'), at, p.ids.uuid(), new Date(at.getTime() + 10 * 60_000)]);
          return id;
        },
        async pinProof(purpose) {
          const id = p.ids.uuid();
          const at = clock.now();
          await adminSql(webDb, `INSERT INTO pin_proofs (id, borrower_id, session_id, device_id, purpose, created_at, expires_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7)`, [id, b.id, sessionId, dev.id, purpose, at, new Date(at.getTime() + 2 * 60_000)]);
          return id;
        },
      };
    },
    async asOrgUser(persona, uo = {}) {
      const u = PERSONAS.orgUsers[persona];
      const app = PERSONAS.orgs[u.org].kind === 'platform' ? 'console' : 'partner';
      const browser = t.browser(app);
      let auth = authenticators.get(persona);
      const passkeyLogin = async (lo: { uv?: boolean; reauth?: boolean } = {}) => {
        const page = await browser.get(`/entrar${lo.reauth ? '?reauth=1' : ''}`);
        const opts = optionsFromHtml<RequestOptionsJSON>(page.text);
        const assertion = (auth as SoftwareAuthenticator).getAssertion(opts, browser.o.origin, lo.uv === false ? { uv: false } : {});
        const r = await browser.post('/entrar', { challenge_id: hiddenValue(page.text, 'challenge_id'), credential: JSON.stringify(assertion), ...(lo.reauth ? { reauth: '1' } : {}) });
        return { status: r.status, text: r.text };
      };
      if (!auth) {
        auth = new SoftwareAuthenticator();
        authenticators.set(persona, auth);
        const mail = [...outbox.all()].reverse().find((e) => e.channel === 'email' && e.to === u.email && e.template === 'ORG_INVITE');
        const link = mail ? /(https?:\/\/[^\s]+\/invitacion\/[A-Za-z0-9_-]{43})/.exec(mail.text)?.[1] : undefined;
        if (!link) throw new Error(`asOrgUser: no invite e-mail for ${persona} (seed: 'personas')`);
        const pathName = new URL(link).pathname;
        const page = await browser.get(pathName);
        const opts = optionsFromHtml<CreationOptionsJSON>(page.text);
        const cred = auth.createCredential(opts, browser.o.origin, uo.uv === false ? { uv: false } : {});
        const r = await browser.post(pathName, { challenge_id: hiddenValue(page.text, 'challenge_id'), credential: JSON.stringify(cred),
          nombre: `${u.label.replace(/\.$/, '')} Persona`, acepto: '1' });
        if (r.status !== 200) throw new Error(`asOrgUser: invite for ${persona} answered ${r.status}`);
      } else {
        const r = await passkeyLogin(uo);
        if (r.status >= 400) throw new Error(`asOrgUser: login for ${persona} answered ${r.status}`);
      }
      return { persona, browser, authenticator: auth, login: passkeyLogin };
    },
    apiClient(kind = 'bancoaPilot') {
      const cert = kind === 'rogue' ? certs.rogueClient : kind === 'expired' ? certs.expiredClient : certs.bancoaClient;
      return new TestApiClient({ clock, baseUrl: p.edge.origins.api, cert, ...(apiKeys ? { signingKey: { keyId: apiKeys.keyId, privateKey: apiKeys.privateKey } } : {}),
        transport: { app: p.edge.apps.api.app } });
    },
    contractEnv<K extends keyof Services>(key: K): ContractEnv<Services[K]> {
      const sys = { request_id: 'req_contract', job: 'contract' };
      const one = async (q: string, v: unknown[]): Promise<string> => {
        const r = await adminSql(webDb, q, v);
        if (!r[0]) throw new Error(`contractEnv: no row for ${q}`);
        return String(Object.values(r[0])[0]);
      };
      const consentOf = (pk: BorrowerPersonaKey): Promise<string> => one(`SELECT consent_id FROM consent_state WHERE borrower_id = $1 AND purpose_code = 'loan_evaluation'
        AND status = 'active' ORDER BY granted_at DESC LIMIT 1`, [PERSONAS.borrowers[pk].id]);
      const refsCache = new Map<string, unknown>();
      return {
        service: p.services[key], isFake: SERVICE_OWNERS[key] ? !active.has(SERVICE_OWNERS[key]) : false, clock,
        refs: {
          certificateId: (pk) => refsCache.get(`cert:${pk}`) as CertificateId,
          consentId: (pk) => refsCache.get(`consent:${pk}`) as ConsentId,
          referralId: (pk) => refsCache.get(`referral:${pk}`) as Uuid,
          documentIds: (pk) => (refsCache.get(`docs:${pk}`) as DocumentId[] | undefined) ?? [],
        },
        async tx<T>(role: DbRole, fn: (tx: Tx) => Promise<T>, as: ContractActor = {}): Promise<T> {
          // refs are resolved lazily from the seeded rows the first time a transaction runs
          if (!refsCache.has('loaded')) {
            refsCache.set('loaded', true);
            const J = PERSONAS.borrowers.juana.id;
            const q = async (k: string, text: string, v: unknown[]) => { const r = await adminSql(webDb, text, v); if (r[0]) refsCache.set(k, Object.values(r[0])[0]); };
            await q('cert:juana', `SELECT id FROM certificates WHERE borrower_id = $1 AND status = 'active' ORDER BY version DESC LIMIT 1`, [J]);
            await q('consent:juana', `SELECT consent_id FROM consent_state WHERE borrower_id = $1 AND purpose_code = 'loan_evaluation' AND status = 'active' LIMIT 1`, [J]);
            await q('referral:mario', `SELECT id FROM referrals WHERE borrower_id = $1 ORDER BY created_at DESC LIMIT 1`, [PERSONAS.borrowers.mario.id]);
            refsCache.set('docs:rosa', (await adminSql(webDb, `SELECT id FROM documents WHERE borrower_id = $1 ORDER BY uploaded_at`, [PERSONAS.borrowers.rosa.id])).map((r) => r.id));
          }
          if (role === 'app_borrower') {
            const c = await t.asBorrower(as.borrower ?? 'juana');
            return web.db.withRole('app_borrower', c.claims(), fn);
          }
          if (role === 'app_lender' || role === 'app_staff') {
            const u = orgUser(as.lenderUser ?? as.staff ?? (role === 'app_lender' ? 'ana' : 'sofia'), { freshAt: clock.now() });
            const consent = as.consentOf ? await consentOf(as.consentOf) : undefined;
            return web.db.withRole(role, u.claims(consent ? { consent_id: consent as ConsentId } : {}), fn);
          }
          if (role === 'app_system') return web.db.withRole('app_system', sys, fn);
          return web.db.withRole(role, { request_id: 'req_contract' }, fn);
        },
        async borrowerCtx(pk) {
          const c = await t.asBorrower(pk);
          return { borrowerId: c.borrowerId, sessionId: c.sessionId, deviceId: c.deviceId, status: 'active', onboardingStep: 'done', kycStatus: 'verified',
            device: { status: 'trusted', firstDevice: true, consentCapableAt: new Date(clock.now().getTime() - 86_400_000), staffMarked: false },
            consentHoldUntil: null, authMethod: 'pin', phoneHint: `***${PERSONAS.borrowers[pk].phone.slice(-2)}`, isSynthetic: true, claims: c.claims };
        },
        orgUser: (pk) => orgUser(pk, { freshAt: clock.now() }),
      };
    },
    async close() {
      await p.stop();
      for (const x of [...data, ctl]) await x.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
  return t;
}
