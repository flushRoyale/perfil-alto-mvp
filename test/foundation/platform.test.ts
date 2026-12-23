// createPlatform / main.ts assembly (§3.6, §2.3, §20.10, §24.1 items 1 and 17): the 8 stub modules boot with every
// listener; the boot warning lists the unserved route constants; services resolve to fakes (tests) or answer
// ServiceUnavailableError; manifest validation refuses bad contributions; fakes are refused outside NODE_ENV=test;
// module contexts bind the event producer and the system() allowlist; the persona seed, the clients, the job and
// event drivers, devtools and the pilot refusals work end to end.
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ModuleManifest } from '../../src/contracts/module.ts';
import { PERSONAS } from '../../src/contracts/personas.ts';
import type { LenderId } from '../../src/contracts/primitives.ts';
import { ROUTES } from '../../src/contracts/routes.ts';
import { MODULE_KEYS } from '../../src/contracts/vocab.ts';
import { ServiceUnavailableError } from '../../src/platform/assembly/services.ts';
import { pilotRefusals } from '../../src/platform/assembly/refusals.ts';
import { sql } from '../../src/platform/db/sql.ts';
import { EventProducerError } from '../../src/platform/events/bus.ts';
import { SystemTxLabelError } from '../../src/platform/system/index.ts';
import { unservedRoutesWarning } from '../../src/main.ts';
import { createTestPlatform, type TestPlatform } from '../harness/createTestPlatform.ts';

const stubs = (): ModuleManifest[] => MODULE_KEYS.map((key) => ({ key, title: key, specRefs: ['test'], routes: {} }));
const httpGet = (url: string): Promise<number> => new Promise((resolve, reject) => {
  http.get(url, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).on('error', reject);
});

describe('createTestPlatform with the 8 stub modules (dev, fakes for everything)', () => {
  let t: TestPlatform;
  beforeAll(async () => { t = await createTestPlatform({ modules: [], listeners: ['web', 'partner', 'console', 'api', 'devtools'] }); });
  afterAll(() => t.close());

  it('boots every listener on port 0 and serves the foundation routes', async () => {
    expect(t.listeners.map((l) => l.kind).sort()).toEqual(['api', 'console', 'devtools', 'partner', 'web']);
    expect(await httpGet(`${t.p.edge.origins.web}${ROUTES.web.offline.path}`)).toBe(200);
    expect(await httpGet(`${t.p.edge.origins.partner}/entrar`)).toBe(200);
    expect(await httpGet(`${t.p.edge.origins.console}/entrar`)).toBe(200);
    expect(await httpGet(`${t.p.edge.origins.devtools}/`)).toBe(200);
    expect(t.p.edge.origins.api.startsWith('https://localhost:')).toBe(true);
  });

  it('lists the route constants nobody serves yet (boot warning), not the foundation ones', () => {
    const unserved = t.p.unservedRoutes();
    expect(unserved).toContain('web /s/inicio');
    expect(unserved).toContain('partner /p/inicio');
    for (const r of ['web /offline', 'web /sw.js', 'web /manifest.webmanifest', 'web /static/*', 'web /s/subidas', 'web /.well-known/perfilalto-ledger-keys.json',
      'devtools /outbox', 'devtools /trabajos', 'api /oauth/token']) expect(unserved).not.toContain(r);
    expect(unservedRoutesWarning(unserved)).toMatch(/^AVISO: \d+ rutas declaradas/);
  });

  it('resolves every service to its fake (no module under test) and registers the jobs', () => {
    expect(Object.values(t.p.serviceStatus()).every((s) => s === 'override')).toBe(true);
    const jobs = t.p.scheduler.jobs().map((j) => j.name);
    for (const j of ['events.dispatch', 'notify.dispatch', 'cleanup.ephemeral', 'ledger.checkpoint', 'audit.archive', 'keys.rotation_check', 'auth.offboard_sync']) expect(jobs).toContain(j);
  });

  it('module contexts: the module is the event producer, system() checks its allowlist, config is its subtree', async () => {
    const ctx = t.context('outputs');
    expect(ctx.config).toEqual(t.config.modules.outputs);
    await expect(ctx.platform.system('consent.not_allowed', async () => 1)).rejects.toBeInstanceOf(SystemTxLabelError);
    expect(await ctx.platform.system('outputs.ceiling_ensure_current', async (tx) => (await tx.one<{ n: number }>(sql`SELECT 1 AS n`)).n)).toBe(1);
    await expect(ctx.platform.system('outputs.ceiling_ensure_current', (tx) => ctx.platform.events.emit(tx, 'consent.granted', {} as never)))
      .rejects.toBeInstanceOf(EventProducerError);
  });

  it('seeds the platform personas: orgs, invited users with invites, the Banco A grantee and API client', async () => {
    const users = await t.sql('control', `SELECT status, count(*)::int AS n FROM org_users GROUP BY status`);
    expect(users).toEqual([{ status: 'invited', n: Object.keys(PERSONAS.orgUsers).length }]);
    const invites = await t.sql('control', 'SELECT count(*)::int AS n FROM org_invites WHERE accepted_at IS NULL');
    expect(invites[0]?.n).toBe(Object.keys(PERSONAS.orgUsers).length);
    expect(t.platform.reference.grantee(PERSONAS.orgs.bancoa.id as LenderId).displayName).toBe('Banco A');
    expect((await t.sql('control', `SELECT client_id FROM api_clients`)).map((r) => r.client_id)).toEqual(['bancoa-pilot']);
    expect(t.outbox.all().filter((e) => e.channel === 'email' && e.template === 'ORG_INVITE')).toHaveLength(Object.keys(PERSONAS.orgUsers).length);
  });

  it('asOrgUser enrolls a passkey through the real invite and keeps the persona id', async () => {
    const ana = await t.asOrgUser('ana');
    const row = await t.sql('control', 'SELECT id, status, mfa_enrolled_at FROM org_users WHERE email_lower = $1', [PERSONAS.orgUsers.ana.email]);
    expect(row[0]).toMatchObject({ id: PERSONAS.orgUsers.ana.id, status: 'active' });
    const again = await ana.login();
    expect(again.status).toBe(200);
    expect((await ana.login({ uv: false })).status).toBeGreaterThanOrEqual(400);
  });

  it('asBorrower gets a live session on its own device (borrower routes answer instead of redirecting to /entrar)', async () => {
    const juana = await t.asBorrower('juana');
    const page = await juana.browser.get('/s/confirmar/0192ffff-0000-7000-8000-000000000009');
    expect(page.status).not.toBe(302);
    const anon = await t.browser('web').get('/s/confirmar/0192ffff-0000-7000-8000-000000000009');
    expect(anon.status).toBe(302);
    expect(anon.location).toMatch(/^\/entrar\?next=/);
  });

  it('apiClient: mTLS client certificate mapping (Banco A ok, rogue refused)', async () => {
    const ok = await t.apiClient('bancoaPilot').request({ method: 'GET', path: '/.well-known/jwks.json', sign: false });
    expect(ok.status).toBe(200);
    const rogue = await t.apiClient('rogue').request({ method: 'POST', path: '/oauth/token', form: { grant_type: 'client_credentials', client_id: 'bancoa-pilot' } });
    expect(rogue.status).toBeGreaterThanOrEqual(400);
  });

  it('runJobs / drainEvents drive the scheduler and dispatchers deterministically', async () => {
    const r = await t.runJobs({ names: ['ledger.checkpoint'] });
    expect(r.every((x) => x.status !== 'failed')).toBe(true);
    expect(await t.drainEvents()).toBeGreaterThanOrEqual(0);
    const due = await t.runJobs();
    expect(due.every((x) => x.status !== 'failed')).toBe(true);
  });

  it('devtools: the jobs page lists the jobs and "Ejecutar ahora" runs one (CSRF-protected)', async () => {
    const b = t.browser('devtools');
    const page = await b.get(ROUTES.devtools.jobs.path);
    expect(page.status).toBe(200);
    expect(page.text).toContain('cleanup.ephemeral');
    const run = await b.post(ROUTES.devtools.jobs.path, { job: 'cleanup.ephemeral' });
    expect(run.status).toBe(200);
    expect(run.text).toContain('succeeded');
    const noToken = await b.post(ROUTES.devtools.jobs.path, { job: 'cleanup.ephemeral', _csrf: 'x' });
    expect(noToken.status).toBe(403);
    const clock = await b.get(ROUTES.devtools.clock.path);
    expect(clock.text).toContain('Adelantar 24h');
  });

  it('pilot refusals: NO-GO gates, synthetic rows, no ceiling parameters, no release manifest', async () => {
    const r = await pilotRefusals({ gates: t.p.gates, legal: t.p.legal, webDb: t.plane.db, controlDb: t.control.db, varDir: t.config.varDir, launchMode: 'pilot' });
    expect(r.reasons.join('\n')).toMatch(/launch gates: NO-GO/);
    expect(r.reasons.join('\n')).toMatch(/ceiling parameters/);
    expect(r.reasons.join('\n')).toMatch(/release manifest missing/);
    expect(r.gatesTable).toMatch(/RESULT: NO-GO/);
  });
});

describe('createTestPlatform without fakes', () => {
  it('a service nobody implements answers ServiceUnavailableError', async () => {
    const t = await createTestPlatform({ modules: [], fakes: 'none', seed: 'none', listeners: [] });
    try {
      expect(t.p.serviceStatus().ceiling).toBe('missing');
      await expect(t.services.ceiling.ensureCurrent(PERSONAS.borrowers.juana.id as never, 'borrower_view')).rejects.toBeInstanceOf(ServiceUnavailableError);
    } finally { await t.close(); }
  });
});

describe('manifest validation and fake refusal (boot problems)', () => {
  const boot = (manifests: ModuleManifest[], config = {}) => createTestPlatform({ modules: [], manifests, seed: 'none', listeners: [], config });

  it('refuses a service provided by a module that does not own it, bad job names, routes of another owner', async () => {
    const m = stubs();
    (m[1] as ModuleManifest).services = { identity: () => ({}) as never };
    (m[2] as ModuleManifest).jobs = [{ name: 'consent.sneaky', schedule: { every: '1h' }, plane: 'data', runKey: () => 'k', run: async () => ({}) }];
    (m[3] as ModuleManifest).routes = { web: (r) => r.get(ROUTES.web.sHome, { guard: 'borrower' }, async (c) => c.text('x')) };
    const e = await boot(m).then(() => null, (x: unknown) => x as Error);
    expect(e?.message).toMatch(/documents provides identity, owned by onboarding/);
    expect(e?.message).toMatch(/job consent\.sneaky: the name must be 'profile\.<name>'/);
    expect(e?.message).toMatch(/\/s\/inicio is owned by selfservice, not consent/);
  });

  it('refuses the registry out of MODULE_KEYS order', async () => {
    await expect(boot(stubs().reverse())).rejects.toThrow(/MODULE_KEYS order/);
  });

  it('refuses fakes outside NODE_ENV=test (§20.10)', async () => {
    await expect(createTestPlatform({ modules: [], seed: 'none', listeners: [], config: { nodeEnv: 'development' } })).rejects.toThrow(/fake services are only allowed with NODE_ENV=test/);
  });
});
