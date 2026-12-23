// The core story end to end (DESIGN §27.1): Juana shares with Banco A (PIN + code) → the application opens → Ana's
// applicant page shows the underwriting dashboard (approve, DSCR 1,98, 12 on-time payments with Banco A) → asking
// Bs 20 000 gives a reduced offer of Bs 14.500 → Mario is declined for capacity, Pedro needs information → Juana's
// access log shows Banco A's views.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PIN, PERSONAS } from '../../../contracts/personas.ts';
import { sql } from '../../../platform/db/sql.ts';
import { createTestPlatform, type OrgClient, type TestPlatform } from '../../../../test/harness/createTestPlatform.ts';
import { socketEnv } from '../../../../test/harness/http.ts';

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

/** GET on the partner app with Ana's cookies, keeping the body as bytes (the test browser reads text). */
async function pdfGet(path: string): Promise<Response> {
  const url = new URL(path, t.p.edge.origins.partner);
  const cookie = [...ana.browser.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  return t.p.edge.apps.partner.app.request(url.toString(), { method: 'GET', headers: { cookie, 'user-agent': ana.browser.userAgent, accept: 'application/pdf', host: url.host } },
    socketEnv({ remoteAddress: '127.0.0.1' }));
}

describe('credit memo (PDF)', () => {
  const text = async (bytes: Uint8Array) => {
    const { extractText, getDocumentProxy } = await import('unpdf');
    const doc = await getDocumentProxy(new Uint8Array(bytes));
    const r = await extractText(doc, { mergePages: false });
    return { pages: r.totalPages, text: (r.text as string[]).map((p) => p.replace(/\s+/g, ' ')) };
  };

  it('the dashboard links the memo; the memo is a 5-page English PDF with the 5 Cs, spread, ratios and the evidence page', async () => {
    const id = await appIdOf(juana.id);
    const page = await ana.browser.get(`/p/clientes/${id}`);
    expect(page.text).toContain(`/p/clientes/${id}/informe.pdf`);
    const res = await pdfGet(`/p/clientes/${id}/informe.pdf`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="credit-memo-PA-\d{4}-\d{6}\.pdf"$/);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (process.env['MEMO_SAMPLE']) (await import('node:fs')).writeFileSync(process.env['MEMO_SAMPLE'], bytes);
    expect(Buffer.from(bytes.slice(0, 5)).toString()).toBe('%PDF-');
    expect(bytes.length).toBeLessThan(80_000);
    const { pages, text: p } = await text(bytes);
    expect(pages).toBe(5);
    expect(p[0]).toContain('Credit Memorandum');
    expect(p[0]).toContain('Juana Mamani Quispe (CI 9990012 LP)');
    expect(p[0]).toContain('Recommendation: Approve as proposed');
    expect(p[0]).toContain('installment Bs 916.80');
    expect(p[0]).toContain('APR_STANDARD');
    expect(p[0]).toContain('not a credit score');
    expect(p[1]).toMatch(/CHARACTER.*CAPACITY.*CAPITAL.*COLLATERAL.*CONDITIONS/);
    expect(p[1]).toContain('installments reported, 12 on time');
    expect(p[1]).toContain('Sales fell 51% during the May-June 2026 blockades');
    expect(p[2]).toContain('Financial spread');
    expect(p[2]).toContain('Normal month');
    expect(p[2]).toContain('Pasanaku');
    expect(p[3]).toContain('Debt service coverage (DSCR) 1.98 >= 1.25 Pass');
    expect(p[3]).toContain('STRESS TEST');
    expect(p[4]).toContain('Consent record and access log');
    expect(p[4]).toContain('PIN + one-time code');
    expect(p[4]).toContain('Downloaded this credit memo');
    expect(p[4]).toContain('Viewed the applicant page');
    expect(p.join(' ')).not.toMatch(/scoring|rating|credit score of/i);
  });

  it('the download is in the borrower\'s access log, with its own text', async () => {
    const j = await t.asBorrower('juana');
    const lines = await t.plane.db.withRole('app_borrower', j.claims(), (tx) => t.platform.accessLog.list(tx, { limit: 30 }));
    const memo = lines.filter((l) => l.action === 'lender.memo.download');
    expect(memo.length).toBeGreaterThanOrEqual(1);
    expect(t.platform.accessLog.toLines(memo)[0]?.lineEs).toContain('descargó un informe de crédito');
  });

  it('Mario\'s memo says decline with the capacity reason; terms in the query reach the memo', async () => {
    const res = await pdfGet(`/p/clientes/${await appIdOf(PERSONAS.borrowers.mario.id)}/informe.pdf`);
    const { text: p } = await text(new Uint8Array(await res.arrayBuffer()));
    expect(p[0]).toContain('Recommendation: Decline');
    expect(p[0]).toContain('REJ_CAPACITY');
    const big = await pdfGet(`/p/clientes/${await appIdOf(juana.id)}/informe.pdf?monto=20000&plazo=12&tasa=18`);
    const { text: q } = await text(new Uint8Array(await big.arrayBuffer()));
    expect(q[0]).toContain('Recommendation: Approve a reduced amount');
    expect(q[0]).toContain('Bs 14,500 over 12 months');
  });

  it('after the borrower revokes, the memo is 404', async () => {
    await t.plane.db.withRole('app_system', { request_id: 'req_t', job: 'test' }, (tx) => t.services.consent.pauseAll(tx, PERSONAS.borrowers.mario.id as never));
    expect((await pdfGet(`/p/clientes/${await appIdOf(PERSONAS.borrowers.mario.id)}/informe.pdf`)).status).toBe(404);
  });
});
