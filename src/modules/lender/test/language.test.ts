// The core story in English (DESIGN §27.7): the ES / EN toggle stores the choice and drops ?lang=, Accept-Language
// picks the default, Juana shares in English (the WhatsApp code and the stored step-up summary stay Spanish), Ana reads
// the underwriting dashboard in English and Juana's access log shows the views in English.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PIN, PERSONAS } from '../../../contracts/personas.ts';
import { createTestPlatform, type OrgClient, type TestPlatform } from '../../../../test/harness/createTestPlatform.ts';

let t: TestPlatform;
let ana: OrgClient;
const juana = PERSONAS.borrowers.juana;
const loc = (r: { headers: Headers }): string => r.headers.get('location') ?? '';

beforeAll(async () => {
  t = await createTestPlatform({ modules: ['onboarding', 'profile', 'consent', 'lender', 'selfservice'], fakes: 'others', listeners: [] });
  await t.drainEvents();
});
afterAll(() => t.close());

describe('language toggle', () => {
  it('?lang=en sets the cookie and redirects without the parameter, keeping the rest of the query', async () => {
    const b = t.browser('web');
    const r = await b.get('/?lang=en&x=1');
    expect(r.status).toBe(303);
    expect(loc(r)).toBe('/?x=1');
    expect(r.setCookies.join(';')).toMatch(/__Host-pa_lang=en;.*Max-Age=34560000.*Path=\/.*HttpOnly.*Secure.*SameSite=Lax/);
    const home = await b.get('/');
    expect(home.text).toContain('<html lang="en">');
    expect(home.text).toContain('Your income profile, with your permission');
    expect(home.text).toContain('Synthetic data · testing only');
    expect(home.text).toMatch(/<a href="\?lang=es" lang="es" hreflang="es" title="Español">ES<\/a>/);
    expect(home.headers.get('content-language')).toBe('en');
    expect(loc(await b.get('/?lang=es'))).toBe('/');
    expect((await b.get('/')).text).toContain('Tu perfil de ingresos, con tu permiso');
  });

  it('an unknown value only drops the parameter; Accept-Language picks the default; Spanish otherwise', async () => {
    const b = t.browser('web');
    const r = await b.get('/?lang=fr');
    expect(loc(r)).toBe('/');
    expect(r.setCookies.join(';')).not.toContain('pa_lang');
    expect((await b.get('/')).text).toContain('<html lang="es-BO">');
    expect((await b.get('/', { 'accept-language': 'en-US,en;q=0.9' })).text).toContain('Lender portal');
    expect((await b.get('/', { 'accept-language': 'es-BO,es;q=0.9,en;q=0.8' })).text).toContain('Portal para entidades');
  });

  it('error pages follow the language', async () => {
    const r = await t.browser('web').get('/no-existe', { 'accept-language': 'en' });
    expect(r.status).toBe(404);
    expect(r.text).toContain('We could not find this page.');
  });
});

describe('the core story in English', () => {
  it('Juana shares in English; the WhatsApp code and the stored summary stay Spanish', async () => {
    await t.asBorrower('juana');
    t.clock.advance('25h');                                             // the new device cools off first
    const b = (await t.asBorrower('juana')).browser;
    await b.get('/s/inicio?lang=en');
    const home = await b.get('/s/inicio');
    expect(home.text).toContain('Share with Banco A');
    expect(home.text).toContain('Sign out');
    const review = loc(await b.get('/s/compartir'));
    const page = await b.get(review);
    expect(page.text).toContain('You are going to share with');
    expect(page.text).toContain('Your identity details (name and ID card number)');
    expect(page.text).toContain('To assess your loan application No.');
    const challenge = loc(await b.post(review, { accion: 'confirmar', s_business: '1' }));
    const stepUp = await b.get(challenge);
    expect(stepUp.text).toContain('Confirm it is you');
    expect(stepUp.text).toContain('Share your data with Banco A for 30 days');
    const stored = await t.sql('BO-B', 'SELECT summary_es FROM step_up_challenges ORDER BY created_at DESC LIMIT 1');
    expect(stored[0]?.['summary_es']).toBe('Compartir tus datos con Banco A por 30 días');
    await b.post(challenge, { pin: DEV_PIN });
    await t.runNotify();
    const otp = t.outbox.otpFor(juana.phone) as string;
    expect(t.outbox.last(juana.phone)?.text).toMatch(/Perfil Alto nunca te pedirá tu PIN ni dinero/);
    await b.post(challenge, { codigo: otp });
    await b.get(review);
    const done = loc(await b.post(review, { accion: 'confirmar', s_business: '1' }));
    expect(done).toMatch(/^\/s\/compartir\/listo\//);
    expect((await b.get(done)).text).toContain('Done. You shared your data.');
    await t.drainEvents();
  });

  it('Ana reads the underwriting dashboard in English', async () => {
    ana = await t.asOrgUser('ana');
    await ana.browser.get('/p/inicio?lang=en');
    const inbox = await ana.browser.get('/p/inicio');
    expect(inbox.text).toContain('Applications');
    const id = (await t.sql('BO-B', 'SELECT id FROM loan_applications WHERE borrower_id = $1', [juana.id]))[0]?.['id'] as string;
    const r = await ana.browser.get(`/p/clientes/${id}`);
    expect(r.status).toBe(200);
    expect(r.text).toContain('<html lang="en">');
    expect(r.text).toContain('Credit assessment');
    expect(r.text).toContain('Approve as requested');
    expect(r.text).toMatch(/Debt service coverage \(DSCR\)<\/td><td>1\.98<\/td><td>≥ 1\.25<\/td><td>✓ Pass/);
    expect(r.text).toContain('Bs 916.80');
    expect(r.text).toContain('Download credit memo (PDF)');
    expect(r.text).not.toMatch(/Evaluación de crédito|Cumple|Cuota mensual/);
  });

  it('Juana\'s access log shows the views in English', async () => {
    const b = (await t.asBorrower('juana')).browser;                  // a fresh browser: choose English again
    await b.get('/s/mis-datos/accesos?lang=en');
    const r = await b.get('/s/mis-datos/accesos');
    expect(r.text).toContain('Who saw my data');
    expect(r.text).toMatch(/Banco A [^<]* viewed your [^<]*your income and your debts · \d+ Oct 2026 \d\d:\d\d · Purpose: to assess your loan application/);
  });
});
