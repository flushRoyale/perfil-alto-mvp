// Selfservice (DESIGN §27.2): public home, the borrower home composed from every module's cards, Mis datos, and the
// access log with its plain-text JSON feed (near real time: a lender view shows up after the borrower's last seq).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../../contracts/personas.ts';
import { createTestPlatform, type TestPlatform } from '../../../../test/harness/createTestPlatform.ts';

let t: TestPlatform;
beforeAll(async () => {
  t = await createTestPlatform({ modules: ['onboarding', 'profile', 'consent', 'lender', 'selfservice'], fakes: 'others', listeners: [] });
  await t.drainEvents();
});
afterAll(() => t.close());

describe('public home', () => {
  it('explains the product, links to login, says the data is synthetic', async () => {
    const r = await t.browser('web').get('/');
    expect(r.status).toBe(200);
    expect(r.text).toContain('Tu perfil de ingresos, con tu permiso');
    expect(r.text).toContain('href="/entrar"');
    expect(r.text).toContain('datos sintéticos');
  });
});

describe('borrower home', () => {
  it('Juana on a new phone: the cooling-off notice, the share card and her profile card', async () => {
    const j = await t.asBorrower('juana');
    const r = await j.browser.get('/s/inicio');
    expect(r.status).toBe(200);
    expect(r.text).toContain('Este teléfono es nuevo');
    expect(r.text).toContain('Compartir con Banco A');
    expect(r.text).toContain('Tu perfil está completo.');
    expect(r.text).toContain('Nadie vio tus datos todavía.');
  });

  it('Mario (seeded consent): the active permission with "Cancelar"', async () => {
    const m = await t.asBorrower('mario');
    const r = await m.browser.get('/s/inicio');
    expect(r.text).toContain('Permisos activos');
    expect(r.text).toMatch(/Banco A puede ver tus datos hasta el \d{2}\/\d{2}\/\d{4}/);
    expect(r.text).toContain('/cancelar');
    expect(r.text).not.toContain('Compartir con Banco A');
  });

  it('Mis datos links to permissions, the access log and the profile', async () => {
    const r = await (await t.asBorrower('mario')).browser.get('/s/mis-datos');
    expect(r.text).toContain('/s/mis-datos/consentimientos');
    expect(r.text).toContain('/s/mis-datos/accesos');
    expect(r.text).toContain('/s/perfil');
  });
});

describe('access log', () => {
  it('shows a Banco A view of Mario\'s data and the feed returns new lines after a seq, as plain text', async () => {
    const m = await t.asBorrower('mario');
    const before = await m.browser.get('/s/mis-datos/accesos');
    expect(before.text).toContain('Nadie vio tus datos todavía.');
    const after0 = /despues=(\d+)/.exec(before.text)?.[1] ?? '0';
    const ana = await t.asOrgUser('ana');
    const appId = (await t.sql('BO-B', 'SELECT id FROM loan_applications WHERE borrower_id = $1', [PERSONAS.borrowers.mario.id]))[0]?.['id'];
    expect((await ana.browser.get(`/p/clientes/${appId}`)).status).toBe(200);
    const feed = await m.browser.request('GET', `/s/mis-datos/accesos/nuevos?despues=${after0}`, { headers: { accept: 'application/json' } });
    expect(feed.status).toBe(200);
    const j = JSON.parse(feed.text) as { items: { seq: number; day_es: string; line_es: string }[]; next: number; message?: string };
    expect(j.items).toHaveLength(1);
    expect(j.items[0]?.line_es).toMatch(/^Banco A · Ana P\. · Agencia 16 de Julio vio .*tus ingresos/);
    expect(j.items[0]?.line_es).not.toMatch(/</);
    expect(j.next).toBe(j.items[0]?.seq);
    expect(j.message).toContain('Hay accesos nuevos');
    const page = await m.browser.get('/s/mis-datos/accesos');
    expect(page.text).toContain('Agencia 16 de Julio');
    const home = await m.browser.get('/s/inicio');
    expect(home.text).toContain('Banco A · Ana P.');
    const empty = JSON.parse((await m.browser.request('GET', `/s/mis-datos/accesos/nuevos?despues=${j.next}`, { headers: { accept: 'application/json' } })).text) as { items: unknown[] };
    expect(empty.items).toHaveLength(0);
  });

  it('requires a session', async () => {
    expect((await t.browser('web').get('/s/mis-datos/accesos')).status).toBe(302);
  });
});
