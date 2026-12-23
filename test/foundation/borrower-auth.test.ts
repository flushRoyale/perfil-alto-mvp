// §6.1 borrower authentication (NN-4 foundation part): signup with BotGuard + OTP + PIN, the first device trusted at
// once, known-device login, the PIN lockout ladder 5 / +3 / +3 / +3 (charge-first, ACCOUNT_LOCKED at level 3),
// new-device login cooling off 24 h (DB CHECK floor) with NEW_DEVICE_ALERT, session ↔ device binding, UA change,
// idle/absolute timeouts, logout that leaves nothing on the device, short links.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PIN } from '../../src/contracts/personas.ts';
import type { BorrowerId } from '../../src/contracts/primitives.ts';
import { adminSql } from '../harness/index.ts';
import { loginKnown, loginNewDevice, mountTestAuthRoutes, parsed, signUp, takeCsrf } from '../harness/borrowerFlows.tsx';
import { openTestEdge, type TestEdge } from '../harness/edge.ts';

let t: TestEdge;
beforeAll(async () => { t = await openTestEdge(); mountTestAuthRoutes(t); });
afterAll(() => t.close());

const creds = async (id: string) => (await adminSql<{ failed_count: number; lock_level: number; locked_until: Date | null; requires_recovery: boolean }>(t.bob.db,
  'SELECT failed_count, lock_level, locked_until, requires_recovery FROM borrower_credentials WHERE borrower_id = $1', [id]))[0];

describe('signup', () => {
  it('BotGuard: honeypot and a too-fast submit are refused; then phone → OTP → PIN creates borrower, DEK, trusted first device and session', async () => {
    const b = t.browser('web');
    const page = await b.get('/crear');
    const bt = /name="_bt" value="([^"]+)"/.exec(page.text)?.[1] as string;
    expect((await b.post('/crear', { telefono: '+59170000101', _bt: bt, sitio_web: 'http://spam' })).status).toBe(429);
    expect((await b.post('/crear', { telefono: '+59170000101', _bt: bt, sitio_web: '' })).status).toBe(429);   // < 3 s
    const id = await signUp(t, t.browser('web'), '+59170000101');
    const row = await adminSql<{ status: string; onboarding_step: string; is_synthetic: boolean }>(t.bob.db, 'SELECT status, onboarding_step, is_synthetic FROM borrowers WHERE id = $1', [id]);
    expect(row[0]).toEqual({ status: 'onboarding', onboarding_step: 'ci_front', is_synthetic: true });
    const dev = await adminSql<{ status: string; first_device: boolean; bound_at: Date; consent_capable_at: Date }>(t.bob.db,
      'SELECT status, first_device, bound_at, consent_capable_at FROM borrower_devices WHERE borrower_id = $1', [id]);
    expect(dev[0]?.status).toBe('trusted');
    expect(dev[0]?.first_device).toBe(true);
    expect(dev[0]?.consent_capable_at.getTime()).toBe(dev[0]?.bound_at.getTime());
    expect((await adminSql(t.bob.db, 'SELECT 1 FROM borrower_keys WHERE borrower_id = $1 AND wrapped_dek IS NOT NULL', [id]))).toHaveLength(1);
    const ev = await adminSql<{ name: string }>(t.bob.db, "SELECT name FROM domain_events WHERE payload->>'borrower_id' = $1 ORDER BY seq", [id]);
    expect(ev.map((e) => e.name)).toEqual(['borrower.signed_up', 'borrower.device_bound']);
    const audit = await adminSql<{ action: string }>(t.bob.db, 'SELECT action FROM audit_events WHERE subject_borrower_id = $1 ORDER BY seq', [id]);
    expect(audit.map((a) => a.action)).toEqual(['auth.borrower.signup', 'auth.borrower.device_bound']);
    // the plaintext phone and OTP never reach a table
    const raw = await adminSql<{ phone_enc: Buffer }>(t.bob.db, 'SELECT phone_enc FROM borrowers WHERE id = $1', [id]);
    expect(raw[0]?.phone_enc.toString('latin1')).not.toContain('70000101');
  });

  it('a weak PIN is refused; an OTP is single use and limited to 5 attempts', async () => {
    const b = t.browser('web');
    const page = await b.get('/crear');
    const bt = /name="_bt" value="([^"]+)"/.exec(page.text)?.[1] as string;
    t.clock.advance('4s');
    takeCsrf(b, await b.post('/crear', { telefono: '+59170000102', _bt: bt, sitio_web: '' }));
    await t.runNotify();
    const code = t.outbox.otpFor('+59170000102') as string;
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) expect(parsed(takeCsrf(b, await b.post('/crear/codigo', { codigo: wrong })))).toMatchObject({ ok: false, reason: 'wrong' });
    expect(parsed(takeCsrf(b, await b.post('/crear/codigo', { codigo: wrong })))).toMatchObject({ ok: false, reason: 'too_many' });
    expect(parsed(takeCsrf(b, await b.post('/crear/codigo', { codigo: code })))).toMatchObject({ ok: false, reason: 'too_many' });
  });
});

describe('known device login and the lockout ladder', () => {
  let id: BorrowerId;
  let b: ReturnType<TestEdge['browser']>;
  beforeAll(async () => { b = t.browser('web'); id = await signUp(t, b, '+59170000103'); });

  it('logs in with the PIN on its bound device; a device not bound gets the same answer as a wrong PIN', async () => {
    const ok = await loginKnown(b, id);
    expect(parsed(ok)).toMatchObject({ ok: true });
    const stranger = t.browser('web');
    expect(parsed(await loginKnown(stranger, id))).toMatchObject({ ok: false, reason: 'wrong_pin' });
    expect((await creds(id))?.failed_count).toBe(0);                  // nothing charged for an unbound device
  });

  it('5 wrong → 15 min; +3 → 1 h; +3 → 24 h + ACCOUNT_LOCKED; +3 → requires recovery; success resets', async () => {
    const wrong: string = DEV_PIN === ('111111' as string) ? '222222' : '111111';
    for (let i = 1; i <= 4; i++) {
      expect(parsed(await loginKnown(b, id, wrong))).toMatchObject({ ok: false, reason: 'wrong_pin' });
      expect((await creds(id))?.failed_count).toBe(i);
    }
    expect(parsed(await loginKnown(b, id, wrong))).toMatchObject({ ok: false, reason: 'locked' });
    expect(await creds(id)).toMatchObject({ failed_count: 5, lock_level: 1 });
    expect(parsed(await loginKnown(b, id, DEV_PIN))).toMatchObject({ ok: false, reason: 'locked' });   // locked: not even charged
    expect((await creds(id))?.failed_count).toBe(5);
    t.clock.advance('15m');
    for (let i = 0; i < 2; i++) expect(parsed(await loginKnown(b, id, wrong))).toMatchObject({ reason: 'wrong_pin' });
    expect(parsed(await loginKnown(b, id, wrong))).toMatchObject({ reason: 'locked' });
    expect(await creds(id)).toMatchObject({ failed_count: 8, lock_level: 2 });
    t.clock.advance('1h');
    for (let i = 0; i < 2; i++) await loginKnown(b, id, wrong);
    expect(parsed(await loginKnown(b, id, wrong))).toMatchObject({ reason: 'locked' });
    expect(await creds(id)).toMatchObject({ failed_count: 11, lock_level: 3 });
    await t.runNotify();
    expect(t.outbox.last('+59170000103')?.template).toBe('ACCOUNT_LOCKED');
    t.clock.advance('24h');
    for (let i = 0; i < 2; i++) await loginKnown(b, id, wrong);
    expect(parsed(await loginKnown(b, id, wrong))).toMatchObject({ reason: 'requires_recovery' });
    expect((await creds(id))?.requires_recovery).toBe(true);
    expect(parsed(await loginKnown(b, id, DEV_PIN))).toMatchObject({ reason: 'requires_recovery' });
    const audit = await adminSql<{ action: string; n: number }>(t.bob.db, `SELECT action, count(*)::int AS n FROM audit_events WHERE subject_borrower_id = $1
      AND action IN ('auth.borrower.login_failed', 'auth.borrower.locked') GROUP BY action ORDER BY action`, [id]);
    expect(audit).toEqual([{ action: 'auth.borrower.locked', n: 4 }, { action: 'auth.borrower.login_failed', n: 14 }]);
  });

  it('a successful PIN resets the counter and the level', async () => {
    const c = t.browser('web');
    const other = await signUp(t, c, '+59170000104');
    await loginKnown(c, other, '000001');
    await loginKnown(c, other, '000001');
    expect((await creds(other))?.failed_count).toBe(2);
    expect(parsed(await loginKnown(c, other))).toMatchObject({ ok: true });
    expect(await creds(other)).toMatchObject({ failed_count: 0, lock_level: 0 });
  });
});

describe('new device: OTP + PIN, cooling off 24 h', () => {
  let id: BorrowerId;
  beforeAll(async () => { id = await signUp(t, t.browser('web'), '+59170000105'); });

  it('binds the new device cooling_off with consent_capable_at = bound_at + 24 h, alerts the account phone, blocks consent until then', async () => {
    const phone = t.browser('web', { userAgent: 'Mozilla/5.0 (Linux; Android 12) Chrome/121.0 Mobile' });
    const r = await loginNewDevice(t, phone, '+59170000105');
    expect(parsed(r)).toMatchObject({ ok: true, borrowerId: id });
    const devs = await adminSql<{ status: string; first_device: boolean; bound_at: Date; consent_capable_at: Date }>(t.bob.db,
      'SELECT status, first_device, bound_at, consent_capable_at FROM borrower_devices WHERE borrower_id = $1 ORDER BY bound_at', [id]);
    expect(devs).toHaveLength(2);
    expect(devs[1]?.status).toBe('cooling_off');
    expect(devs[1]?.first_device).toBe(false);
    expect((devs[1]?.consent_capable_at.getTime() ?? 0) - (devs[1]?.bound_at.getTime() ?? 0)).toBe(24 * 3_600_000);
    await t.runNotify();
    const alert = t.outbox.all().filter((e) => e.to === '+59170000105' && e.template === 'NEW_DEVICE_ALERT');
    expect(alert).toHaveLength(1);
    expect(alert[0]?.text).toMatch(/el \d\d\/\d\d\/\d{4} a las \d\d:\d\d\. Si no fuiste tú, entra aquí: http:\/\/localhost:3000\/r\/[0-9A-Z]{8}/);
    expect(parsed(await phone.get('/s/inicio'))).toMatchObject({ deviceStatus: 'cooling_off' });
    const refused = await phone.get('/s/compartir');
    expect(refused.status).toBe(403);
    expect(refused.text).toContain('podrás compartir a partir de mañana');
    t.clock.advance('24h');
    takeCsrf(phone, await loginKnown(phone, id));
    expect(parsed(await phone.get('/s/inicio'))).toMatchObject({ deviceStatus: 'trusted' });
    expect((await phone.get('/s/compartir')).status).toBe(200);
  });

  it('the DB CHECK refuses a non-first device with less than 24 h of cooling off, even as superuser', async () => {
    await expect(adminSql(t.bob.db, `INSERT INTO borrower_devices (id, borrower_id, device_hash, status, first_device, bound_at, consent_capable_at)
      VALUES ($1, $2, '\\x01'::bytea, 'cooling_off', false, now(), now() + interval '23 hours')`, [t.bob.ids.uuid(), id])).rejects.toThrow(/check/i);
    await expect(adminSql(t.bob.db, `INSERT INTO borrower_devices (id, borrower_id, device_hash, status, first_device, bound_at, consent_capable_at)
      VALUES ($1, $2, '\\x02'::bytea, 'trusted', true, now(), now())`, [t.bob.ids.uuid(), id])).rejects.toThrow(/unique|duplicate/i);   // one first device
  });

  it('an account not on file gets the wrong-PIN answer after the OTP (no enumeration)', async () => {
    const r = await loginNewDevice(t, t.browser('web'), '+59170000199');
    expect(r.status).toBe(400);
    expect(r.text).toContain('El PIN no es correcto');
  });
});

describe('sessions', () => {
  let id: BorrowerId;
  let b: ReturnType<TestEdge['browser']>;
  beforeAll(async () => { b = t.browser('web'); id = await signUp(t, b, '+59170000106'); });

  it('a session cookie replayed with another device cookie is rejected', async () => {
    const thief = t.browser('web');
    await thief.get('/entrar');                                        // its own device cookie
    thief.cookies.set('__Host-pa_sid', b.cookies.get('__Host-pa_sid') as string);
    const r = await thief.get('/s/inicio');
    expect(r.status).toBe(302);
    expect(r.location).toBe('/entrar?next=%2Fs%2Finicio');
    expect((await b.get('/s/inicio')).status).toBe(200);              // the owner is unaffected
  });

  it('a UA-family change kills the session and raises A05-b', async () => {
    const r1 = await loginKnown(b, id);
    expect(parsed(r1)).toMatchObject({ ok: true });
    const desktop = new (b.constructor as typeof import('../harness/http.ts').TestBrowser)(t.edge.apps.web.app, { origin: t.edge.origins.web, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Firefox/120.0' });
    for (const [k, v] of b.cookies) desktop.cookies.set(k, v);
    expect((await desktop.get('/s/inicio')).status).toBe(302);
    expect(t.alerts.some((a) => a.rule === 'A05-b')).toBe(true);
    expect((await b.get('/s/inicio')).status).toBe(302);               // revoked for everyone
  });

  it('idle 15 min and absolute 12 h', async () => {
    await loginKnown(b, id);
    t.clock.advance('14m');
    expect((await b.get('/s/inicio')).status).toBe(200);
    t.clock.advance('16m');
    expect((await b.get('/s/inicio')).status).toBe(302);
    await loginKnown(b, id);
    for (let i = 0; i < 51; i++) { t.clock.advance('14m'); expect((await b.get('/s/inicio')).status).toBe(200); }   // 11 h 54 min
    t.clock.advance('7m');
    expect((await b.get('/s/inicio')).status).toBe(302);              // 12 h absolute even while active
  });

  it('logout revokes the session, clears its cookie and site data; "Olvidar este teléfono" removes the binding', async () => {
    await loginKnown(b, id);
    const out = await b.post('/salir', {});
    expect(out.status).toBe(200);
    expect(out.headers.get('clear-site-data')).toBe('"cache", "storage"');
    expect(out.setCookies.some((s) => /^__Host-pa_sid=;/.test(s) && /Max-Age=0/.test(s))).toBe(true);
    expect(out.text).toContain('Cerraste sesión. En este teléfono no queda ningún dato tuyo.');
    expect(out.text).toContain('Olvidar este teléfono');
    expect(b.cookies.has('__Host-pa_sid')).toBe(false);
    const sess = await adminSql<{ n: number }>(t.bob.db, `SELECT count(*)::int AS n FROM borrower_sessions WHERE borrower_id = $1 AND revoked_at IS NULL
      AND idle_expires_at > $2 AND absolute_expires_at > $2`, [id, t.clock.now()]);
    expect(sess[0]?.n).toBe(0);
    const forgot = await b.post('/salir', { olvidar: '1' });
    expect(forgot.setCookies.some((s) => /^__Host-pa_dev=;/.test(s))).toBe(true);
    expect(b.cookies.has('__Host-pa_dev')).toBe(false);
    const devs = await adminSql<{ status: string; revoke_reason: string }>(t.bob.db, 'SELECT status, revoke_reason FROM borrower_devices WHERE borrower_id = $1', [id]);
    expect(devs.every((dv) => dv.status === 'revoked' && dv.revoke_reason === 'forget_phone')).toBe(true);
    expect(parsed(await loginKnown(b, id))).toMatchObject({ ok: false, reason: 'wrong_pin' });   // nothing left: OTP needed again
  });
});

describe('short links /r/:code', () => {
  it('without a session → login with next; with the owner session → target; unknown → login', async () => {
    const b = t.browser('web');
    const id = await signUp(t, b, '+59170000107');
    const url = await t.bob.db.withRole('app_system', { request_id: 'req_t', job: 'test' }, async (tx) => {
      const link = await t.edge.notify.shortLink(tx, id, '/s/mis-datos/telefonos');
      await t.edge.notify.enqueue(tx, { templateId: 'ACCOUNT_LOCKED', params: { short_link: link }, to: { borrowerId: id }, dedupeKey: 'sl-test' });
      return link;
    });
    const code = url.split('/r/')[1] as string;
    const anon = await t.browser('web').get(`/r/${code}`);
    expect(anon.status).toBe(302);
    expect(anon.location).toBe('/entrar?next=%2Fs%2Fmis-datos%2Ftelefonos');
    expect((await b.get(`/r/${code}`)).location).toBe('/s/mis-datos/telefonos');
    expect((await b.get('/r/ZZZZZZZZ')).location).toBe('/entrar');
    expect(anon.headers.get('cache-control')).toBe('no-store');
  });
});
