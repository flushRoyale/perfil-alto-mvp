// Lender portal (§9.1, §9.4, E3): consent.granted opens the application; the inbox shows no personal data; the applicant
// page logs ONE access event with all scopes BEFORE reading and the borrower sees it; revoked consent ⇒ 404; roles without
// portal.applicants.view ⇒ 404; the dev-only sign-in opens a partner session.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../../contracts/personas.ts';
import { createTestPlatform, type OrgClient, type TestPlatform } from '../../../../test/harness/createTestPlatform.ts';

let t: TestPlatform;
let ana: OrgClient;
const mario = PERSONAS.borrowers.mario;

beforeAll(async () => {
  t = await createTestPlatform({ modules: ['onboarding', 'profile', 'consent', 'lender'], fakes: 'others', listeners: [] });
  await t.drainEvents();
  ana = await t.asOrgUser('ana');
});
afterAll(() => t.close());

const appIdOf = async (borrowerId: string): Promise<string> =>
  (await t.sql('BO-B', 'SELECT id FROM loan_applications WHERE borrower_id = $1', [borrowerId]))[0]?.['id'] as string;

describe('applications', () => {
  it('the seeded consents opened borrower-initiated applications routed to the pilot branch', async () => {
    const rows = await t.sql('BO-B', 'SELECT borrower_id, origin, branch_id, status, application_ref FROM loan_applications ORDER BY opened_at');
    expect(rows.map((r) => r['borrower_id']).sort()).toEqual([mario.id, PERSONAS.borrowers.pedro.id].sort());
    expect(rows.every((r) => r['origin'] === 'borrower_initiated' && r['branch_id'] === PERSONAS.orgs.bancoa.branches['16JUL'].id && r['status'] === 'open')).toBe(true);
    expect(await t.drainEvents()).toBe(0);                          // idempotent: nothing pending, nothing duplicated
  });

  it('the inbox lists them without personal data', async () => {
    const r = await ana.browser.get('/p/inicio');
    expect(r.status).toBe(200);
    expect((r.text.match(/PA-\d{4}-\d{6}/g) ?? []).length).toBe(2);
    expect(r.text).not.toContain('Mario');
    expect(r.text).not.toContain('Bs ');
  });
});

describe('applicant page', () => {
  it('shows the consented blocks with tiers and logs one access event visible to the borrower', async () => {
    const id = await appIdOf(mario.id);
    const before = (await t.sql('BO-B', "SELECT count(*)::int AS n FROM audit_events WHERE action = 'lender.portal.applicant.view'"))[0]?.['n'] as number;
    const r = await ana.browser.get(`/p/clientes/${id}`);
    expect(r.status).toBe(200);
    expect(r.text).toContain('Mario Huanca Apaza');
    expect(r.text).toContain('Bs 5.000');                            // typical month
    expect(r.text).toContain('Camioneta usada');                     // business assets (business scope)
    expect(r.text).toContain('Banco o cooperativa');                 // his verified Banco A loan
    expect(r.text).toContain('Verificado');
    const ev = await t.sql('BO-B', "SELECT data_scopes, visible_to_borrower, subject_borrower_id FROM audit_events WHERE action = 'lender.portal.applicant.view' ORDER BY seq DESC LIMIT 1");
    expect((await t.sql('BO-B', "SELECT count(*)::int AS n FROM audit_events WHERE action = 'lender.portal.applicant.view'"))[0]?.['n']).toBe(before + 1);
    expect(ev[0]).toMatchObject({ visible_to_borrower: true, subject_borrower_id: mario.id });
    expect(ev[0]?.['data_scopes']).toContain('income:verified');
    expect((await t.sql('BO-B', 'SELECT first_viewed_at IS NOT NULL AS seen FROM loan_applications WHERE id = $1', [id]))[0]?.['seen']).toBe(true);
    const log = await t.asBorrower('mario');
    const lines = await t.plane.db.withRole('app_borrower', log.claims(), (tx) => t.platform.accessLog.list(tx, { limit: 10 }));
    expect(lines.some((l) => l.action === 'lender.portal.applicant.view' && l.actorLabel.includes('Banco A'))).toBe(true);
  });

  it('a lender admin (no portal.applicants.view) gets the 404 page; an unknown id is 404', async () => {
    const lucia = await t.asOrgUser('lucia');
    expect((await lucia.browser.get(`/p/clientes/${await appIdOf(mario.id)}`)).status).toBe(404);
    expect((await ana.browser.get('/p/clientes/01a14600-0000-7000-8000-000000000000')).status).toBe(404);
  });

  it('after the borrower revokes, the page is 404 and the inbox says the permission ended', async () => {
    const pedroId = await appIdOf(PERSONAS.borrowers.pedro.id);
    expect((await ana.browser.get(`/p/clientes/${pedroId}`)).status).toBe(200);
    await t.plane.db.withRole('app_system', { request_id: 'req_t', job: 'test' }, (tx) => t.services.consent.pauseAll(tx, PERSONAS.borrowers.pedro.id as never));
    expect((await ana.browser.get(`/p/clientes/${pedroId}`)).status).toBe(404);
    expect((await ana.browser.get('/p/inicio')).text).toContain('terminado');
  });
});

describe('dev-only sign-in', () => {
  it('opens a partner session for Raúl (risk manager) from devtools', async () => {
    const dev = t.browser('devtools');
    const page = await dev.get('/m/lender/entrar');
    expect(page.status).toBe(200);
    expect(page.text).toContain('atajo de desarrollo');
    const r = await dev.post('/m/lender/entrar', { persona: 'raul' });
    expect(r.status).toBe(200);                                       // a page with a refresh + link (CSP form-action blocks a cross-origin 303)
    expect(r.text).toMatch(/http:\/\/localhost:\d+\/p\/inicio/);
    const cookie = /__Host-pp_sid=([^;]+)/.exec(r.headers.get('set-cookie') ?? '')?.[1];
    expect(cookie).toBeTruthy();
    const partner = t.browser('partner');
    partner.cookies.set('__Host-pp_sid', cookie as string);
    const home = await partner.get('/p/inicio');
    expect(home.status).toBe(200);
    expect(home.text).toContain('Solicitudes');
    expect((await t.sql('control', "SELECT count(*)::int AS n FROM audit_events WHERE action = 'lender.dev_sign_in'"))[0]?.['n']).toBe(1);
  });
});
