// Borrower login pages (§6.1): new device (phone → code → PIN, device cooling off 24 h), known device (PIN only),
// uniform answers for unknown phones and wrong PINs, and the seeded persona accounts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PIN, PERSONAS } from '../../../contracts/personas.ts';
import { createTestPlatform, type TestPlatform } from '../../../../test/harness/createTestPlatform.ts';
import type { TestBrowser } from '../../../../test/harness/http.ts';

let t: TestPlatform;
beforeAll(async () => { t = await createTestPlatform({ modules: ['onboarding'], fakes: 'others', listeners: [] }); });
afterAll(() => t.close());

const juana = PERSONAS.borrowers.juana;

async function loginNewDevice(b: TestBrowser, phone: string, pin = DEV_PIN) {
  await b.get('/entrar');
  const start = await b.post('/entrar', { telefono: phone.replace('+591', '') });
  expect(start.status).toBe(303);
  expect(start.headers.get('location')).toBe('/entrar/codigo');
  await t.runNotify();
  await t.runNotify();
  await b.get('/entrar/codigo');
  const code = await b.post('/entrar/codigo', { codigo: t.outbox.otpFor(phone) as string });
  expect(code.status).toBe(303);
  expect(code.headers.get('location')).toBe('/entrar/pin');
  await b.get('/entrar/pin');
  return b.post('/entrar/pin', { pin });
}

describe('seeded personas', () => {
  it('creates every persona once, synthetic, with the KYC state of §22.2', async () => {
    const rows = await t.sql('BO-B', 'SELECT id, status, kyc_status, onboarding_step, is_synthetic FROM borrowers ORDER BY id');
    expect(rows).toHaveLength(8);
    expect(rows.every((r) => r['is_synthetic'] === true)).toBe(true);
    const byId = new Map(rows.map((r) => [r['id'], r]));
    expect(byId.get(juana.id)).toMatchObject({ status: 'active', kyc_status: 'verified', onboarding_step: 'done' });
    expect(byId.get(PERSONAS.borrowers.luis.id)).toMatchObject({ kyc_status: 'review' });
    expect(byId.get(PERSONAS.borrowers.elena.id)).toMatchObject({ status: 'onboarding', onboarding_step: 'ci_front' });
    const ids = await t.sql('BO-B', 'SELECT count(*)::int AS n FROM borrower_identity');
    expect(ids[0]?.['n']).toBe(4);                                  // juana, rosa, mario, pedro
  });
});

describe('new device', () => {
  it('phone → code → PIN opens a session on a cooling-off device', async () => {
    const b = t.browser('web');
    const done = await loginNewDevice(b, juana.phone);
    expect(done.status).toBe(303);
    expect(done.headers.get('location')).toBe('/s/inicio');
    const dev = await t.sql('BO-B', "SELECT status, consent_capable_at > bound_at + interval '23 hours' AS cools FROM borrower_devices "
      + 'WHERE borrower_id = $1 AND NOT first_device ORDER BY bound_at DESC LIMIT 1', [juana.id]);
    expect(dev[0]).toMatchObject({ status: 'cooling_off', cools: true });
    const again = await b.get('/entrar');
    expect(again.status).toBe(303);                                 // already logged in → next
    await t.runNotify();
    expect(t.outbox.all().some((m) => m.template === 'NEW_DEVICE_ALERT')).toBe(true);
  });

  it('keeps ?next= through the flow when it is a borrower path', async () => {
    const b = t.browser('web');
    await b.get('/entrar?next=/s/mis-datos');
    const start = await b.post('/entrar?next=/s/mis-datos', { telefono: PERSONAS.borrowers.rosa.phone });
    expect(start.headers.get('location')).toBe('/entrar/codigo?next=%2Fs%2Fmis-datos');
    const b2 = t.browser('web');
    await b2.get('/entrar');
    const evil = await b2.post('/entrar?next=https://evil.example/', { telefono: PERSONAS.borrowers.carmen.phone });
    expect(evil.headers.get('location')).toBe('/entrar/codigo');
  });

  it('a wrong code and a wrong PIN re-render the form with the error (400)', async () => {
    const b = t.browser('web');
    await b.get('/entrar');
    await b.post('/entrar', { telefono: PERSONAS.borrowers.mario.phone });
    await t.runNotify();
    await b.get('/entrar/codigo');
    const bad = await b.post('/entrar/codigo', { codigo: '000000' === t.outbox.otpFor(PERSONAS.borrowers.mario.phone) ? '111111' : '000000' });
    expect(bad.status).toBe(400);
    expect(bad.text).toContain('El código no es correcto');
    await b.post('/entrar/codigo', { codigo: t.outbox.otpFor(PERSONAS.borrowers.mario.phone) as string });
    await b.get('/entrar/pin');
    const wrong = await b.post('/entrar/pin', { pin: '135792' });
    expect(wrong.status).toBe(400);
    expect(wrong.text).toContain('El PIN no es correcto');
  });

  it('an unknown phone gets the same answer as a wrong PIN', async () => {
    const r = await loginNewDevice(t.browser('web'), '+59171234560');
    expect(r.status).toBe(400);
    expect(r.text).toContain('El PIN no es correcto');
  });

  it('refuses a phone outside Bolivia with a field error', async () => {
    const b = t.browser('web');
    await b.get('/entrar');
    const r = await b.post('/entrar', { telefono: '+14155550100' });
    expect(r.status).toBe(400);
    expect(r.text).toContain('Escribe un celular de Bolivia');
  });
});

describe('known device', () => {
  it('after logout, /entrar offers the account bound to this phone and logs in with the PIN alone', async () => {
    const b = t.browser('web');
    await loginNewDevice(b, PERSONAS.borrowers.pedro.phone);
    await b.get('/entrar/pausar');                                  // any page, to take a session-bound CSRF token
    const out = await b.post('/salir', {});
    expect([200, 303]).toContain(out.status);
    const page = await b.get('/entrar');
    expect(page.status).toBe(200);
    expect(page.text).toContain('Entrar como ***04');
    const id = /name="borrower" value="([^"]+)"/.exec(page.text)?.[1];
    expect(id).toBe(PERSONAS.borrowers.pedro.id);
    const wrong = await b.post('/entrar/pin', { borrower: id as string, pin: '135792' });
    expect(wrong.status).toBe(400);
    const ok = await b.post('/entrar/pin', { borrower: id as string, pin: DEV_PIN });
    expect(ok.status).toBe(303);
    expect(ok.headers.get('location')).toBe('/s/inicio');
  });
});

describe('information pages', () => {
  it('/crear and /entrar/pausar render', async () => {
    const b = t.browser('web');
    expect((await b.get('/crear')).text).toContain('personas de prueba');
    expect((await b.get('/entrar/pausar')).text).toContain('Pausar todo');
  });
});
