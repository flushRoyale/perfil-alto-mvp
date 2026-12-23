// F4 end to end through HTTP (§10.6, §7.2, §7.11, §7.13): draft → review → PIN + code on /s/confirmar → ledger grant
// with signed receipt, event, webhook and notification → revoke with the PIN only. Also: optional boxes change the
// draft hash (an old proof no longer matches), a cooling-off device cannot share, declining leaves nothing behind.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PIN, PERSONAS } from '../../../contracts/personas.ts';
import type { ConsentId } from '../../../contracts/primitives.ts';
import { ed25519Verify } from '../../../platform/crypto/index.ts';
import { verifyLedgers } from '../../../platform/ledger/index.ts';
import { createTestPlatform, type TestPlatform } from '../../../../test/harness/createTestPlatform.ts';
import type { TestBrowser } from '../../../../test/harness/http.ts';

let t: TestPlatform;
const juana = PERSONAS.borrowers.juana;

beforeAll(async () => {
  t = await createTestPlatform({ modules: ['onboarding', 'profile', 'consent'], fakes: 'others', listeners: [] });
});
afterAll(() => t.close());

/** A session for a persona on a device that is already consent-capable (the seed's first device is not this browser's). */
async function capable(persona: 'juana' | 'mario' | 'pedro' | 'rosa') {
  await t.asBorrower(persona);
  t.clock.advance('25h');
  return t.asBorrower(persona);
}

const location = (r: { headers: Headers }): string => r.headers.get('location') ?? '';

/** Runs the foundation step-up page: PIN, then the code sent to the account phone. */
async function stepUp(b: TestBrowser, challengePath: string, phone: string): Promise<string> {
  await b.get(challengePath);
  const afterPin = await b.post(challengePath, { pin: DEV_PIN });
  expect(afterPin.status).toBeLessThan(400);
  await t.runNotify();
  await t.runNotify();
  await b.get(challengePath);
  const done = await b.post(challengePath, { codigo: t.outbox.otpFor(phone) as string });
  expect(done.status).toBe(303);
  return location(done);
}

describe('share with Banco A', () => {
  let consentId: ConsentId;
  let b: TestBrowser;

  it('creates a draft with a new application ref and shows the consent screen', async () => {
    b = (await capable('juana')).browser;
    const start = await b.get('/s/compartir');
    expect(start.status).toBe(303);
    expect(location(start)).toMatch(/^\/s\/compartir\/revisar\/[0-9a-f-]{36}$/);
    const page = await b.get(location(start));
    expect(page.status).toBe(200);
    expect(page.text).toContain('Vas a compartir con Banco A');
    expect(page.text).toContain('Tus ingresos por QR de los últimos 6 meses');
    expect(page.text).toMatch(/Evaluar tu solicitud de crédito N° PA-\d{4}-\d{6}/);
    expect(page.text).toContain('Todavía no tienes este dato');           // ceiling (outputs module postponed)
    expect(page.text).toContain('Incluye los gastos de tu negocio');
    expect(page.text).toContain('Confirmar con mi PIN');
    expect((await b.get('/s/compartir')).headers.get('location')).toBe(location(start));   // the open draft is reused
  });

  it('PIN + code, then "Compartir ahora" writes the ledger grant, receipt, event, webhook and notification', async () => {
    const review = location(await b.get('/s/compartir'));
    await b.get(review);
    const confirm = await b.post(review, { accion: 'confirmar', s_business: '1' });
    expect(confirm.status).toBe(303);
    expect(location(confirm)).toMatch(/^\/s\/confirmar\//);
    const back = await stepUp(b, location(confirm), juana.phone);
    expect(back).toBe(review);
    const final = await b.get(review);
    expect(final.text).toContain('Compartir ahora');
    const grant = await b.post(review, { accion: 'confirmar', s_business: '1' });
    expect(grant.status).toBe(303);
    expect(location(grant)).toMatch(/^\/s\/compartir\/listo\/[0-9A-Z]{8}$/);
    const done = await b.get(location(grant));
    expect(done.text).toContain('Listo. Compartiste tus datos.');

    const state = await t.sql('BO-B', "SELECT consent_id, status, scope_tokens, application_ref FROM consent_state WHERE borrower_id = $1 AND purpose_code = 'loan_evaluation'", [juana.id]);
    expect(state).toHaveLength(1);
    consentId = state[0]?.['consent_id'] as ConsentId;
    expect(state[0]?.['status']).toBe('active');
    expect(state[0]?.['scope_tokens']).toEqual(['business:self_reported', 'essentials:self_reported', 'identity:verified', 'income:verified', 'obligations:self_reported']);

    const receipt = await t.sql('BO-B', 'SELECT payload_canonical, signature, key_id FROM consent_receipts WHERE consent_id = $1', [consentId]);
    expect(receipt).toHaveLength(1);
    const kms = t.plane.kms;
    expect(kms.verify(receipt[0]?.['key_id'] as string, receipt[0]?.['payload_canonical'] as Buffer, receipt[0]?.['signature'] as Buffer)).toBe(true);
    void ed25519Verify;
    expect((await t.sql('BO-B', "SELECT count(*)::int AS n FROM domain_events WHERE name = 'consent.granted' AND payload->>'consent_id' = $1", [consentId]))[0]?.['n']).toBe(1);
    expect((await t.sql('BO-B', "SELECT count(*)::int AS n FROM webhook_outbox WHERE event_type = 'consent.granted' AND consent_id = $1", [consentId]))[0]?.['n']).toBe(1);
    await t.runNotify();
    expect(t.outbox.all().some((m) => m.template === 'CONSENT_GRANTED')).toBe(true);
    const ledger = await verifyLedgers({ db: t.plane.db, plane: t.plane.id, kms, ledgers: ['consent'], checks: [1, 2, 3] } as never);
    expect(ledger.ok).toBe(true);
  });

  it('a second visit to /s/compartir goes to the active permission', async () => {
    const r = await b.get('/s/compartir');
    expect(location(r)).toBe(`/s/mis-datos/consentimientos/${consentId}`);
  });

  it('ConsentService: effective consent and the borrower list', async () => {
    const eff = await t.plane.db.withRole('app_system', { request_id: 'req_t', job: 'test' }, (tx) => t.services.consent.getEffective(tx, consentId));
    expect(eff).toMatchObject({ consentId, purpose: 'loan_evaluation', direction: 'outbound' });
    const page = await b.get('/s/mis-datos/consentimientos');
    expect(page.text).toContain('Banco A');
    expect(page.text).toContain('Cancelar');
  });

  it('revoke: a wrong PIN is refused; the right PIN ends it with a receipt, webhook and notification', async () => {
    const path = `/s/mis-datos/consentimientos/${consentId}/cancelar`;
    const form = await b.get(path);
    expect(form.text).toContain('¿Quieres cancelar el permiso de Banco A?');
    const wrong = await b.post(path, { pin: '135792' });
    expect(wrong.status).toBe(400);
    expect((await t.sql('BO-B', 'SELECT status FROM consent_state WHERE consent_id = $1', [consentId]))[0]?.['status']).toBe('active');
    const ok = await b.post(path, { pin: DEV_PIN });
    expect(ok.status).toBe(303);
    expect(location(ok)).toContain('?cancelado=1');
    expect((await t.sql('BO-B', 'SELECT status, end_reason FROM consent_state WHERE consent_id = $1', [consentId]))[0]).toMatchObject({ status: 'revoked', end_reason: 'borrower_request' });
    expect((await t.sql('BO-B', 'SELECT count(*)::int AS n FROM consent_receipts WHERE consent_id = $1', [consentId]))[0]?.['n']).toBe(2);
    expect((await t.sql('BO-B', "SELECT count(*)::int AS n FROM webhook_outbox WHERE event_type = 'consent.revoked'"))[0]?.['n']).toBe(1);
    await t.runNotify();
    expect(t.outbox.all().some((m) => m.template === 'CONSENT_REVOKED')).toBe(true);
    const detail = await b.get(location(ok));
    expect(detail.text).toContain('Cancelaste el permiso');
  });
});

describe('seeded sharers', () => {
  it('Mario and Pedro shared with Banco A through the ledger (receipts, events), with their default scopes', async () => {
    for (const k of ['mario', 'pedro'] as const) {
      const id = PERSONAS.borrowers[k].id;
      const s = await t.sql('BO-B', "SELECT consent_id, status, scope_tokens FROM consent_state WHERE borrower_id = $1 AND purpose_code = 'loan_evaluation'", [id]);
      expect(s).toHaveLength(1);
      expect(s[0]?.['status']).toBe('active');
      expect(s[0]?.['scope_tokens']).toContain('business:self_reported');
      expect((await t.sql('BO-B', 'SELECT count(*)::int AS n FROM consent_receipts WHERE consent_id = $1', [s[0]?.['consent_id']]))[0]?.['n']).toBe(1);
    }
    const mario = await t.sql('BO-B', "SELECT scope_tokens FROM consent_state WHERE borrower_id = $1", [PERSONAS.borrowers.mario.id]);
    expect(mario[0]?.['scope_tokens']).toContain('obligations:verified');   // his Banco A loan arrives verified
  });
});

describe('guards and drafts', () => {
  it('a cooling-off device sees when it can share and the POST is refused', async () => {
    const rosa = await t.asBorrower('rosa', { device: 'new' });
    const review = location(await rosa.browser.get('/s/compartir'));
    const page = await rosa.browser.get(review);
    expect(page.text).toContain('podrás compartir a partir del');
    const r = await rosa.browser.post(review, { accion: 'confirmar', s_business: '1' });
    expect(r.status).toBe(403);
    expect((await t.sql('BO-B', 'SELECT count(*)::int AS n FROM consent_state WHERE borrower_id = $1', [rosa.borrowerId]))[0]?.['n']).toBe(0);
  });

  it('changing an optional box changes the draft hash; a proof for the old hash is not used', async () => {
    const b = (await capable('rosa')).browser;
    const review = location(await b.get('/s/compartir'));
    await b.get(review);
    const draftId = review.split('/').pop();
    const before = (await t.sql('BO-B', 'SELECT draft_hash FROM consent_drafts WHERE id = $1', [draftId]))[0]?.['draft_hash'] as Buffer;
    const confirm = await b.post(review, { accion: 'confirmar', s_business: '1' });
    await stepUp(b, location(confirm), PERSONAS.borrowers.rosa.phone);
    const changed = await b.post(review, { accion: 'guardar' });                  // business unticked
    expect(location(changed)).toBe(review);
    const after = (await t.sql('BO-B', 'SELECT draft_hash FROM consent_drafts WHERE id = $1', [draftId]))[0]?.['draft_hash'] as Buffer;
    expect(after.equals(before)).toBe(false);
    const page = await b.get(review);
    expect(page.text).toContain('Confirmar con mi PIN');                 // the earlier proof does not match: a new confirmation is needed
    expect(page.text).not.toContain('Compartir ahora');
  });

  it('"No quiero compartir" declines the draft', async () => {
    const b = (await t.asBorrower('rosa')).browser;
    const review = location(await b.get('/s/compartir'));
    await b.get(review);
    const r = await b.post(review, { accion: 'no' });
    expect(r.text).toContain('No compartiste tus datos');
    expect((await t.sql('BO-B', 'SELECT status FROM consent_drafts WHERE id = $1', [review.split('/').pop()]))[0]?.['status']).toBe('declined');
  });

  it('pauseAll (app_system) revokes every active outbound consent with device_compromise; the webhook says borrower_request', async () => {
    const n = await t.plane.db.withRole('app_system', { request_id: 'req_t', job: 'test' }, (tx) => t.services.consent.pauseAll(tx, PERSONAS.borrowers.mario.id as never));
    expect(n).toBe(1);
    const s = await t.sql('BO-B', "SELECT status, end_reason FROM consent_state WHERE borrower_id = $1 AND purpose_code = 'loan_evaluation'", [PERSONAS.borrowers.mario.id]);
    expect(s[0]).toMatchObject({ status: 'revoked', end_reason: 'device_compromise' });
    const wh = await t.sql('BO-B', "SELECT payload FROM webhook_outbox WHERE event_type = 'consent.revoked' ORDER BY created_at DESC, consent_seq DESC LIMIT 1");
    expect(JSON.stringify(wh[0]?.['payload'])).toContain('borrower_request');
  });
});
