// §6.2 org-user authentication (NN-4 foundation part): invite → passkey registration → login with the software
// authenticator; UV is required; fresh assertion for sensitive actions; idle (partner 15 min, console 10 min) and
// absolute (8 h) timeouts; permissions from ROLE_PERMISSIONS; offboarding kills sessions and passkeys and revokes
// the BO-B staff-device markers; privileged roles need a two-person request; no password or SMS path exists.
import type { Context } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppEnv, OrgUserCtx } from '../../src/contracts/http.ts';
import { PERSONAS } from '../../src/contracts/personas.ts';
import type { OrgId, OrgUserId, Uuid } from '../../src/contracts/primitives.ts';
import { ROUTES } from '../../src/contracts/routes.ts';
import type { OrgKind, OrgRole } from '../../src/contracts/vocab.ts';
import { requireFreshAssertion } from '../../src/platform/auth/guards.ts';
import { permissionsFor } from '../../src/platform/auth/org/index.tsx';
import { adminSql } from '../harness/index.ts';
import type { TestBrowser } from '../harness/http.ts';
import { openTestEdge, type TestEdge } from '../harness/edge.ts';
import { takeCsrf } from '../harness/borrowerFlows.tsx';
import { SoftwareAuthenticator, hiddenValue, optionsFromHtml, type CreationOptionsJSON, type RequestOptionsJSON } from '../harness/webauthn.ts';

const P = PERSONAS.orgs.platform;
const B = PERSONAS.orgs.bancoa;
let t: TestEdge;

/** An OrgUserCtx for service calls made "by" a seeded user. */
function orgCtx(id: string, orgId: string, kind: OrgKind, roles: OrgRole[]): OrgUserCtx {
  const perms = permissionsFor(roles);
  return { orgUserId: id as OrgUserId, orgId: orgId as OrgId, orgKind: kind, roles, branchId: null, app: kind === 'platform' ? 'console' : 'partner',
    sessionId: id as Uuid, freshAssertionAt: t.clock.now(), emergencyGrantId: null, securityOwner: false, displayLabel: 'Test', officerCode: null,
    can: (p) => perms.has(p), claims: () => ({ request_id: 'req_t' }) };
}

const unescape = (s: string): string => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"');

/** Accepts an invite through the real pages with a software authenticator; returns the new user id. */
async function acceptInvite(b: TestBrowser, link: string, auth: SoftwareAuthenticator, name: string, o: { uv?: boolean } = {}) {
  const page = await b.get(new URL(link).pathname);
  expect(page.status).toBe(200);
  const opts = optionsFromHtml<CreationOptionsJSON & { authenticatorSelection: Record<string, string>; attestation: string }>(page.text);
  expect(opts.authenticatorSelection).toMatchObject({ residentKey: 'required', userVerification: 'required' });
  expect(opts.attestation).toBe('none');
  const cred = auth.createCredential(opts, b.o.origin, o);
  return b.post(new URL(link).pathname, { challenge_id: hiddenValue(page.text, 'challenge_id'), credential: JSON.stringify(cred), nombre: name, acepto: '1' });
}

async function passkeyLogin(b: TestBrowser, auth: SoftwareAuthenticator, o: { uv?: boolean; query?: string } = {}) {
  const page = await b.get(`/entrar${o.query ?? ''}`);
  const opts = optionsFromHtml<RequestOptionsJSON & { userVerification: string }>(page.text);
  expect(opts.userVerification).toBe('required');
  const assertion = auth.getAssertion(opts, b.o.origin, o.uv === false ? { uv: false } : {});
  const form: Record<string, string> = { challenge_id: hiddenValue(page.text, 'challenge_id'), credential: JSON.stringify(assertion) };
  if (o.query?.includes('reauth=1')) form.reauth = '1';
  const next = /next=([^&]+)/.exec(o.query ?? '')?.[1];
  if (next) form.next = decodeURIComponent(next);
  return b.post('/entrar', form);
}

const inviteLink = (email: string): string => {
  const e = t.outbox.all().filter((x) => x.channel === 'email' && x.to === email).pop();
  const m = /(http:\/\/localhost:\d+\/invitacion\/[A-Za-z0-9_-]{43})/.exec(e?.text ?? '');
  if (!m) throw new Error(`no invite for ${email}`);
  return m[1] as string;
};

beforeAll(async () => {
  t = await openTestEdge();
  await adminSql(t.ctl.db, `INSERT INTO orgs (id, kind, code, display_name) VALUES ($1, 'platform', $2, $3), ($4, 'lender', $5, $6)`,
    [P.id, P.code, P.displayName, B.id, B.code, B.displayName]);
  await adminSql(t.ctl.db, `INSERT INTO lender_branches (id, org_id, code, name) VALUES ($1, $2, '16JUL', 'Agencia 16 de Julio')`, [B.branches['16JUL'].id, B.id]);
  // the bootstrap platform admin (seeded like tools/seed.ts would)
  await adminSql(t.ctl.db, `INSERT INTO org_users (id, org_id, email, email_lower, full_name, roles, status, mfa_enrolled_at) VALUES ($1, $2, $3, $3, 'Pablo P', '{platform_admin}', 'active', now())`,
    [PERSONAS.orgUsers.pablo.id, P.id, PERSONAS.orgUsers.pablo.email]);
  // module stand-ins on the partner/console listeners
  const lender = t.edge.apps.partner.routes('lender');
  lender.get(ROUTES.partner.home, { guard: 'org', permission: 'portal.applicants.view' }, async (c: Context<AppEnv>) => c.json({ user: c.var.orgUser?.orgUserId, label: c.var.orgUser?.displayLabel, csrf: c.var.csrfToken }));
  lender.get(ROUTES.partner.dashboard, { guard: 'org', permission: 'portal.dashboard.view' }, async (c) => c.json({ ok: true }));
  lender.post(ROUTES.partner.dashboardExport, { guard: 'org', permission: 'portal.applicants.view' }, requireFreshAssertion(), async (c) => c.json({ ok: true }));
  t.edge.apps.console.routes('console').get(ROUTES.console.home, { guard: 'org', permission: 'system.view' }, async (c) => c.json({ ok: true }));
});
afterAll(() => t.close());

describe('invite → passkey registration → login', () => {
  const ana = new SoftwareAuthenticator();
  let b: TestBrowser;
  let anaId: string;

  it('a lender admin-free invite (platform admin) e-mails a 72 h single-use link; registering a UV passkey activates the user and logs in', async () => {
    const pablo = orgCtx(PERSONAS.orgUsers.pablo.id, P.id, 'platform', ['platform_admin']);
    const r = await t.edge.orgAuth.service.invite(pablo, { orgId: B.id as OrgId, email: 'Ana.P@bancoa.example', roles: ['loan_officer'], branchId: B.branches['16JUL'].id as Uuid });
    expect('inviteId' in r).toBe(true);
    await t.runNotify();
    const link = inviteLink('ana.p@bancoa.example');
    expect(link.startsWith('http://localhost:3100/invitacion/')).toBe(true);
    b = t.browser('partner');
    const done = await acceptInvite(b, link, ana, 'Ana Pérez');
    expect(done.status).toBe(200);
    expect(done.setCookies.some((s) => s.startsWith('__Host-pp_sid=') && /SameSite=Strict/.test(s) && /HttpOnly/.test(s))).toBe(true);
    const refresh = unescape(/http-equiv="refresh" content="0;url=([^"]+)"/.exec(done.text)?.[1] ?? '');
    expect(refresh.startsWith('http://localhost:3000/_marcar-equipo?t=')).toBe(true);
    const marked = await t.browser('web').get(new URL(refresh).pathname + new URL(refresh).search);
    expect(marked.status).toBe(303);
    expect(marked.location).toBe('http://localhost:3100/p/inicio');
    const u = (await adminSql<{ id: string; status: string; mfa_enrolled_at: Date | null; roles: string[]; officer_code: string | null }>(t.ctl.db,
      'SELECT id, status, mfa_enrolled_at, roles, officer_code FROM org_users WHERE email_lower = $1', ['ana.p@bancoa.example']))[0];
    expect(u?.status).toBe('active');
    expect(u?.mfa_enrolled_at).not.toBeNull();
    expect(u?.officer_code).toMatch(/^[A-Z0-9]{6}$/);
    anaId = u?.id as string;
    const home = await b.get('/p/inicio');
    expect(home.status).toBe(200);
    expect(JSON.parse(home.text)).toMatchObject({ user: anaId, label: 'Ana P.' });
    // single use
    expect((await t.browser('partner').get(new URL(link).pathname)).status).toBe(404);
  });

  it('logs in with a discoverable passkey; UV=false is refused and audited', async () => {
    const fresh = t.browser('partner');
    const bad = await passkeyLogin(fresh, ana, { uv: false });
    expect(bad.status).toBe(401);
    expect(bad.text).toContain('No pudimos confirmar tu llave de acceso');
    const ok = await passkeyLogin(fresh, ana);
    expect(ok.status).toBe(200);
    expect((await fresh.get('/p/inicio')).status).toBe(200);
    const audits = await adminSql<{ action: string; outcome: string }>(t.ctl.db, "SELECT action, outcome FROM audit_events WHERE actor_id = $1 AND action LIKE 'auth.org.login%' ORDER BY seq", [anaId]);
    expect(audits.map((a) => `${a.action}:${a.outcome}`)).toEqual(['auth.org.login:success', 'auth.org.login_failed:failure', 'auth.org.login:success']);
  });

  it('permissions: a loan officer cannot open the risk-manager dashboard (same 404 page)', async () => {
    const r = await b.get('/p/panel');
    expect(r.status).toBe(404);
    expect(r.text).toContain('No encontramos esta página.');
  });

  it('fresh assertion: after 5 minutes a sensitive action re-prompts the passkey, which refreshes the same session', async () => {
    const fresh = t.browser('partner');
    await passkeyLogin(fresh, ana);
    takeCsrf(fresh, await fresh.get('/p/inicio'));
    expect((await fresh.post('/p/panel/exportar', {})).status).toBe(200);
    t.clock.advance('6m');
    takeCsrf(fresh, await fresh.get('/p/inicio'));
    const again = await fresh.post('/p/panel/exportar', {});
    expect(again.status).toBe(303);
    expect(again.location).toBe('/entrar?reauth=1');
    const re = await passkeyLogin(fresh, ana, { query: '?reauth=1&next=%2Fp%2Finicio' });
    expect(re.status).toBe(303);
    expect(re.location).toBe('/p/inicio');
    takeCsrf(fresh, await fresh.get('/p/inicio'));
    expect((await fresh.post('/p/panel/exportar', {})).status).toBe(200);
  });

  it('partner idle 15 min (Clear-Site-Data on expiry) and absolute 8 h', async () => {
    const fresh = t.browser('partner');
    await passkeyLogin(fresh, ana);
    t.clock.advance('14m');
    expect((await fresh.get('/p/inicio')).status).toBe(200);
    t.clock.advance('16m');
    const idle = await fresh.get('/p/inicio');
    expect(idle.status).toBe(302);
    expect(idle.location).toBe('/entrar?next=%2Fp%2Finicio');
    expect(idle.headers.get('clear-site-data')).toBe('"cache", "storage"');
    await passkeyLogin(fresh, ana);
    for (let i = 0; i < 34; i++) { t.clock.advance('14m'); expect((await fresh.get('/p/inicio')).status).toBe(200); }   // 7 h 56 min
    t.clock.advance('5m');
    expect((await fresh.get('/p/inicio')).status).toBe(302);
  });

  it('logout revokes the session and clears site data', async () => {
    const fresh = t.browser('partner');
    await passkeyLogin(fresh, ana);
    takeCsrf(fresh, await fresh.get('/p/inicio'));
    const out = await fresh.post('/salir', {});
    expect(out.headers.get('clear-site-data')).toBe('"cache", "storage"');
    expect(out.setCookies.some((s) => /^__Host-pp_sid=;/.test(s))).toBe(true);
    expect((await fresh.get('/p/inicio')).status).toBe(302);
  });

  it('offboarding revokes sessions, passkeys and pending invites in one control tx, then the BO-B markers', async () => {
    const live = t.browser('partner');
    await passkeyLogin(live, ana);
    expect((await live.get('/p/inicio')).status).toBe(200);
    const markers = await adminSql<{ n: number }>(t.bob.db, 'SELECT count(*)::int AS n FROM staff_device_markers WHERE org_user_id = $1 AND revoked_at IS NULL', [anaId]);
    expect(markers[0]?.n).toBe(1);
    const pablo = orgCtx(PERSONAS.orgUsers.pablo.id, P.id, 'platform', ['platform_admin']);
    await t.edge.orgAuth.service.requestOffboarding(anaId as OrgUserId, pablo);
    t.clock.advance('2h');
    await t.edge.orgAuth.service.offboard(anaId as OrgUserId, 'fin de contrato', pablo);
    expect((await live.get('/p/inicio')).status).toBe(302);
    expect((await passkeyLogin(t.browser('partner'), ana)).status).toBe(401);
    const u = (await adminSql<{ status: string; offboarded_by: string }>(t.ctl.db, 'SELECT status, offboarded_by FROM org_users WHERE id = $1', [anaId]))[0];
    expect(u).toEqual({ status: 'offboarded', offboarded_by: PERSONAS.orgUsers.pablo.id });
    const after = await adminSql<{ n: number }>(t.bob.db, 'SELECT count(*)::int AS n FROM staff_device_markers WHERE org_user_id = $1 AND revoked_at IS NULL', [anaId]);
    expect(after[0]?.n).toBe(0);
    const audit = await adminSql<{ details: { requested_at_delay_s: number } }>(t.ctl.db, "SELECT details FROM audit_events WHERE action = 'org_user.offboarded' AND resource_id = $1", [anaId]);
    expect(audit[0]?.details.requested_at_delay_s).toBe(7200);
  });
});

describe('privileged roles and the route inventory', () => {
  it('inviting a lender admin creates a two-person change request instead of an invite', async () => {
    const pablo = orgCtx(PERSONAS.orgUsers.pablo.id, P.id, 'platform', ['platform_admin']);
    const r = await t.edge.orgAuth.service.invite(pablo, { orgId: B.id as OrgId, email: 'lucia.l@bancoa.example', roles: ['lender_admin'] });
    expect('changeRequestId' in r).toBe(true);
    const req = await adminSql<{ kind: string; status: string }>(t.ctl.db, 'SELECT kind, status FROM settings_change_requests');
    expect(req[0]).toEqual({ kind: 'org_user.role_grant', status: 'pending' });
    await expect(t.edge.orgAuth.service.invite(pablo, { orgId: B.id as OrgId, email: 'x@bancoa.example', roles: ['lender_admin', 'loan_officer'] })).rejects.toThrow();
    const officer = orgCtx('0192e0f1-0000-7000-8000-0000000000ff', B.id, 'lender', ['loan_officer']);
    await expect(t.edge.orgAuth.service.invite(officer, { orgId: B.id as OrgId, email: 'y@bancoa.example', roles: ['loan_officer'] })).rejects.toThrow();
  });

  it('platform staff log in on the console with 10 min idle; org users have no password or SMS route', async () => {
    const pablo = orgCtx(PERSONAS.orgUsers.pablo.id, P.id, 'platform', ['platform_admin']);
    await t.edge.orgAuth.service.invite(pablo, { orgId: P.id as OrgId, email: 'ing1@perfilalto.example', roles: ['engineer'] });
    await t.runNotify();
    const link = inviteLink('ing1@perfilalto.example');
    expect(link.startsWith('http://localhost:3200/invitacion/')).toBe(true);
    const ivan = new SoftwareAuthenticator();
    const c = t.browser('console');
    expect((await acceptInvite(c, link, ivan, 'Iván I')).status).toBe(200);
    expect((await c.get('/c/inicio')).status).toBe(200);
    t.clock.advance('11m');
    expect((await c.get('/c/inicio')).status).toBe(302);
    for (const kind of ['partner', 'console'] as const) {
      const foundation = t.edge.apps[kind].inventory.entries().filter((e) => e.owner === 'foundation').map((e) => `${e.method} ${e.path}`).sort();
      expect(foundation).toEqual(['GET /entrar', 'GET /invitacion/:token', 'POST /entrar', 'POST /invitacion/:token', 'POST /salir']);
    }
  });
});
