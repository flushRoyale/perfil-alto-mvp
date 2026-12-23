// The core story end to end (DESIGN §27.1): Juana shares with Banco A (PIN + code) → the application opens → Ana's
// applicant page shows the underwriting dashboard (approve, DSCR 1,98, 12 on-time payments with Banco A) → asking
// Bs 20 000 gives a reduced offer of Bs 14.500 → Mario is declined for capacity, Pedro needs information → Juana's
// access log shows Banco A's views.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PIN, PERSONAS } from '../../../contracts/personas.ts';
import { sql } from '../../../platform/db/sql.ts';
import { createTestPlatform, type OrgClient, type TestPlatform } from '../../../../test/harness/createTestPlatform.ts';

let t: TestPlatform;
let ana: OrgClient;
const juana = PERSONAS.borrowers.juana;
const loc = (r: { headers: Headers }): string => r.headers.get('location') ?? '';
const appIdOf = async (borrowerId: string): Promise<string> =>
  (await t.sql('BO-B', 'SELECT id FROM loan_applications WHERE borrower_id = $1', [borrowerId]))[0]?.['id'] as string;

beforeAll(async () => {
  t = await createTestPlatform({ modules: ['onboarding', 'profile', 'consent', 'lender'], fakes: 'others', listeners: [] });
  await t.drainEvents();
  // Juana shares live: her browser device cools off 24 h first (new phone), then PIN + code
  await t.asBorrower('juana');
  t.clock.advance('25h');
  const b = (await t.asBorrower('juana')).browser;
  const review = loc(await b.get('/s/compartir'));
  await b.get(review);
  const challenge = loc(await b.post(review, { accion: 'confirmar', s_business: '1' }));
  await b.get(challenge);
  await b.post(challenge, { pin: DEV_PIN });
  await t.runNotify();
  await b.post(challenge, { codigo: t.outbox.otpFor(juana.phone) as string });
  await b.get(review);
  expect(loc(await b.post(review, { accion: 'confirmar', s_business: '1' }))).toMatch(/^\/s\/compartir\/listo\//);
  await t.drainEvents();
  ana = await t.asOrgUser('ana');                                     // after the clock moved: portal sessions last at most 8 h
});
afterAll(() => t.close());

describe('underwriting dashboard', () => {
  it('Juana: approve, ratios against the policy, statements, history with Banco A, assumptions', async () => {
    const r = await ana.browser.get(`/p/clientes/${await appIdOf(juana.id)}`);
    expect(r.status).toBe(200);
    expect(r.text).toContain('Evaluación de crédito');
    expect(r.text).toContain('No es un puntaje');
    expect(r.text).toContain('Recomendación de la herramienta: Aprobar lo pedido');
    expect(r.text).toContain('APR_STANDARD');
    expect(r.text).toMatch(/Cobertura de deuda \(DSCR\)<\/td><td>1,98<\/td><td>≥ 1,25<\/td><td>✓ Cumple/);
    expect(r.text).toContain('Cuota mensual: <strong><span class="money">Bs 916,80</span>');
    expect(r.text).toContain('12 cuotas reportadas, a tiempo: 12');
    expect(r.text).toContain('Meses de bloqueo (2026-05,2026-06)');
    expect(r.text).toContain('Perfil Alto nunca comparte ahorros');
    expect((r.text.match(/class="shock"/g) ?? []).length).toBe(2);
    expect(r.text).not.toMatch(/\b(score|rating|puntaje de crédito)\b/i);
  });

  it('asking Bs 20 000 over 12 months: approve a reduced amount (Bs 14.500), the stress test fails', async () => {
    const r = await ana.browser.get(`/p/clientes/${await appIdOf(juana.id)}?monto=20000&plazo=12&tasa=18`);
    expect(r.text).toContain('Aprobar un monto menor');
    expect(r.text).toContain('Bs 14.500');
    expect(r.text).toMatch(/DSCR con ventas −20 %<\/td><td>0,80<\/td><td>≥ 1,00<\/td><td>✗ No cumple/);
    const bad = await ana.browser.get(`/p/clientes/${await appIdOf(juana.id)}?monto=abc&plazo=999`);
    expect(bad.status).toBe(200);                                     // invalid inputs fall back to the defaults
    expect(bad.text).toContain('Bs 916,80');
  });

  it('Mario: decline for capacity (REJ_CAPACITY), two late payments in his Banco A history', async () => {
    const r = await ana.browser.get(`/p/clientes/${await appIdOf(PERSONAS.borrowers.mario.id)}`);
    expect(r.text).toContain('Recomendación de la herramienta: Rechazar');
    expect(r.text).toContain('REJ_CAPACITY');
    expect(r.text).toContain('10 cuotas reportadas, a tiempo: 8');
    expect(r.text).toContain('Camioneta usada');
  });

  it('Pedro: request information (household expenses missing)', async () => {
    const r = await ana.browser.get(`/p/clientes/${await appIdOf(PERSONAS.borrowers.pedro.id)}`);
    expect(r.text).toContain('Pedir más información');
    expect(r.text).toContain('Falta: gastos del hogar');
    expect(r.text).toContain('Sin créditos anteriores con Banco A');
  });

  it("the lender's own history is readable only with the consent and the access event (RLS)", async () => {
    const rows = await t.plane.db.withRole('app_lender', { request_id: 'req_t', lender_id: PERSONAS.orgs.bancoa.id, actor_type: 'lender_user',
      actor_id: PERSONAS.orgUsers.ana.id }, (tx) => tx.query(sql`SELECT id FROM lender_core_history`));
    expect(rows).toHaveLength(0);                                      // no consent claim, no access event: nothing
    expect((await t.sql('BO-B', 'SELECT count(*)::int AS n FROM lender_core_history'))[0]?.['n']).toBe(23);
  });

  it("Juana's access log shows Banco A's views", async () => {
    const j = await t.asBorrower('juana');
    const lines = await t.plane.db.withRole('app_borrower', j.claims(), (tx) => t.platform.accessLog.list(tx, { limit: 20 }));
    expect(lines.filter((l) => l.action === 'lender.portal.applicant.view').length).toBeGreaterThanOrEqual(3);
  });
});
