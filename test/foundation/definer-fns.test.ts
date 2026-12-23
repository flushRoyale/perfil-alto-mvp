// SECURITY DEFINER entry points (§4.6 "fn" cells, §24.1 deliverable 6): one happy path and one refusal per function,
// run under the role that owns the call, so plpgsql errors surface here rather than in a module.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../src/contracts/personas.ts';
import type { Claims } from '../../src/contracts/platform.ts';
import { sha256 } from '../../src/platform/crypto/hash.ts';
import { jcs } from '../../src/platform/crypto/jcs.ts';
import { sql } from '../../src/platform/db/index.ts';
import {
  BANCOA, adminSql, borrowerClaims, claims, grantConsent, insertBorrower, insertGrantee, openTestPlane, revokeConsent,
  type BorrowerFixture, type GrantedConsent, type TestPlane,
} from '../harness/index.ts';

let t: TestPlane;
let a: BorrowerFixture;
let b: BorrowerFixture;
let ca: GrantedConsent;
const ana = PERSONAS.orgUsers.ana;
const apiClient = '0192e0c1-0000-7000-8000-000000000001';
const officer = (extra: Partial<Claims> = {}) => claims.lender(BANCOA.id, ana.id, extra);
const api = (extra: Partial<Claims> = {}) => claims.lender(BANCOA.id, apiClient, { actorType: 'api_client', ...extra });
const hex = (x: Buffer): string => x.toString('hex');

beforeAll(async () => {
  t = await openTestPlane();
  await insertGrantee(t);
  a = await insertBorrower(t, { id: PERSONAS.borrowers.juana.id, phone: PERSONAS.borrowers.juana.phone });
  b = await insertBorrower(t, { id: PERSONAS.borrowers.rosa.id, phone: PERSONAS.borrowers.rosa.phone });
  ca = await grantConsent(t, a, { scopes: ['identity:verified', 'income:verified'], children: ['repayment_reporting'] });
});
afterAll(() => t.close());

describe('ids and notifications', () => {
  it('next_yearly_ref numbers RC and PA separately per year (IdService)', async () => {
    const refs = await t.db.withRole('app_public', claims.public(), async (tx) => [await t.ids.trackingNo(tx), await t.ids.trackingNo(tx), await t.ids.applicationRef(tx)]);
    expect(refs).toEqual(['RC-2026-000001', 'RC-2026-000002', 'PA-2026-000001']);
    await expect(t.db.withRole('app_auth', claims.auth(), (tx) => t.ids.trackingNo(tx))).rejects.toThrow(/permission denied/);
  });

  it('notify_enqueue stores the row and its short link for the caller, dedupes, and the NN-10 CHECK blocks amounts', async () => {
    const n = (o: Record<string, unknown>) => ({ id: t.ids.uuid(), borrower_id: a.borrowerId, to_phone_enc: '01', to_phone_bidx: '02', channel: 'whatsapp',
      template_id: 'CONSENT_GRANTED', template_version: 1, params: { lender_name: 'Banco A' }, status: 'queued', ...o });
    const first = n({ dedupe_key: 'k1', rendered_text: 'Compartiste tus datos con Banco A. Mira tu comprobante: http://localhost:3000/r/AB12CD34',
      short_link: { code: 'AB12CD34', target_path: '/s/mis-datos/recibos/R1', expires_at: '2026-11-11T00:00:00.000Z' } });
    const id1 = await t.db.withRole('app_borrower', borrowerClaims(a), (tx) => tx.one<{ id: string }>(sql`SELECT notify_enqueue(${first}::jsonb) AS id`));
    const id2 = await t.db.withRole('app_borrower', borrowerClaims(a), (tx) => tx.one<{ id: string }>(sql`SELECT notify_enqueue(${n({ dedupe_key: 'k1', rendered_text: 'x' })}::jsonb) AS id`));
    expect(id2.id).toBe(id1.id);
    expect((await adminSql(t.db, "SELECT 1 FROM short_links WHERE code = 'AB12CD34'")).length).toBe(1);
    await expect(t.db.withRole('app_borrower', borrowerClaims(a), (tx) => tx.query(sql`SELECT notify_enqueue(${n({ borrower_id: b.borrowerId, rendered_text: 'hola' })}::jsonb)`)))
      .rejects.toThrow(/notifies only itself/);
    await expect(t.db.withRole('app_system', claims.system(), (tx) => tx.query(sql`SELECT notify_enqueue(${n({ rendered_text: 'Te prestamos Bs 1.250 hoy' })}::jsonb)`)))
      .rejects.toThrow(/check constraint/);
    const own = await t.db.withRole('app_borrower', borrowerClaims(a), (tx) => tx.query(sql`SELECT id FROM notifications`));
    expect(own).toHaveLength(1);
  });
});

describe('lender API helpers', () => {
  it('webhook_enqueue numbers webhooks per consent and refuses another lender\'s consent', async () => {
    const w = (type: string) => ({ id: t.ids.uuid(), lender_id: BANCOA.id, event_id: t.ids.uuid(), event_type: type, consent_id: ca.consentId, payload: { consent_id: ca.consentId } });
    await t.db.withRole('app_lender', officer(), async (tx) => {
      await tx.query(sql`SELECT webhook_enqueue(${w('consent.granted')}::jsonb)`);
      await tx.query(sql`SELECT webhook_enqueue(${w('profile.updated')}::jsonb)`);
    });
    const seqs = await adminSql<{ consent_seq: number }>(t.db, 'SELECT consent_seq FROM webhook_outbox WHERE consent_id = $1 ORDER BY consent_seq', [ca.consentId]);
    expect(seqs.map((s) => s.consent_seq)).toEqual([1, 2]);
    await expect(t.db.withRole('app_lender', claims.lender('0192e009-0000-7000-8000-000000000001', ana.id), (tx) =>
      tx.query(sql`SELECT webhook_enqueue(${{ ...w('consent.granted'), lender_id: '0192e009-0000-7000-8000-000000000001' }}::jsonb)`))).rejects.toThrow(/does not match/);
  });

  it('receipt_append accepts a receipt that names its ledger row, and refuses a forged record hash', async () => {
    const [l] = await adminSql<{ seq: number; record_hash: Buffer }>(t.db, "SELECT seq, record_hash FROM consent_ledger WHERE consent_id = $1 AND event_type = 'granted'", [ca.consentId]);
    const payload = (rh: string) => jcs({ receipt_code: 'R1', consent_id: ca.consentId, ledger_seq: l?.seq, record_hash: rh, event_type: 'granted' });
    const r = (rh: string) => ({ id: t.ids.uuid(), receipt_code: 'R1', consent_id: ca.consentId, ledger_seq: l?.seq, event_type: 'granted', borrower_id: a.borrowerId,
      payload: hex(payload(rh)), signature: hex(t.kms.sign('ledger', payload(rh)).signature), key_id: 'bo-b-ledger-1' });
    await expect(t.db.withRole('app_borrower', borrowerClaims(a), (tx) => tx.query(sql`SELECT receipt_append(${r('00'.repeat(32))}::jsonb)`))).rejects.toThrow(/does not match the ledger row/);
    await t.db.withRole('app_borrower', borrowerClaims(a), (tx) => tx.query(sql`SELECT receipt_append(${r(hex(l?.record_hash as Buffer))}::jsonb)`));
    expect(await t.db.withRole('app_borrower', borrowerClaims(a), (tx) => tx.query(sql`SELECT receipt_code FROM consent_receipts`))).toEqual([{ receipt_code: 'R1' }]);
    await expect(t.db.withRole('app_borrower', borrowerClaims(b), (tx) => tx.query(sql`SELECT receipt_append(${{ ...r(hex(l?.record_hash as Buffer)), id: t.ids.uuid() }}::jsonb)`)))
      .rejects.toThrow(/does not match/);
  });

  it('rate_take is a token bucket on the app clock, with role-bound key prefixes', async () => {
    const take = () => t.db.withRole('app_borrower', borrowerClaims(a), (tx) => tx.one<{ allowed: boolean; retry_after_s: number }>(sql`SELECT * FROM rate_take('brw:otp:x', 2, 0.5, 1)`));
    expect([(await take()).allowed, (await take()).allowed]).toEqual([true, true]);
    expect(await take()).toEqual({ allowed: false, retry_after_s: 2 });
    t.clock.advance('2s');
    expect((await take()).allowed).toBe(true);
    await expect(t.db.withRole('app_borrower', borrowerClaims(a), (tx) => tx.query(sql`SELECT * FROM rate_take('lnd:x', 2, 1, 1)`))).rejects.toThrow(/prefix/);
  });

  it('idem_store / idem_lookup are scoped to the calling API client', async () => {
    const h = sha256('POST|/v0/x|digest');
    await t.db.withRole('app_lender', api(), (tx) => tx.query(sql`SELECT idem_store('key-00000001', 'POST', '/v0/x', ${h}, 201, ${Buffer.from('enc')})`));
    const hit = await t.db.withRole('app_lender', api(), (tx) => tx.one(sql`SELECT * FROM idem_lookup('key-00000001', 'POST', '/v0/x', ${h})`));
    expect(hit).toMatchObject({ hit: true, hash_match: true, status_code: 201 });
    const other = await t.db.withRole('app_lender', api(), (tx) => tx.one(sql`SELECT * FROM idem_lookup('key-00000001', 'POST', '/v0/x', ${sha256('other')})`));
    expect(other).toMatchObject({ hit: true, hash_match: false });
    await expect(t.db.withRole('app_lender', officer(), (tx) => tx.query(sql`SELECT * FROM idem_lookup('key-00000001', 'POST', '/v0/x', ${h})`))).rejects.toThrow(/API clients only/);
  });

  it('token_issue binds a consent token (scope subset, TTL ≤ consent), token_lookup re-reads the consent; revocation revokes it', async () => {
    const issue = (scopes: string[]) => t.db.withRole('app_lender', api(), (tx) => tx.one<{ token_id: string; expires_at: Date }>(sql`SELECT * FROM token_issue(${{
      id: t.ids.uuid(), token_hash: hex(sha256(`cat_${scopes.join()}`)), token_type: 'consent', consent_id: ca.consentId, scope_tokens: scopes,
      purpose_code: 'loan_evaluation', application_ref: ca.applicationRef, cnf_x5t_s256: 'thumb', ttl_s: 300 }}::jsonb)`));
    const tok = await issue(['income:verified']);
    expect(tok.expires_at.getTime() - t.clock.now().getTime()).toBe(300_000);
    await expect(issue(['certificate:signed'])).rejects.toThrow(/not valid for this token/);
    const look = () => t.db.withRole('app_lender', api(), (tx) => tx.one<{ consent_status: string; revoked_at: Date | null; borrower_id: string }>(
      sql`SELECT * FROM token_lookup(${sha256('cat_income:verified')})`));
    expect(await look()).toMatchObject({ consent_status: 'active', revoked_at: null, borrower_id: a.borrowerId });
    const c2 = await grantConsent(t, a, { scopes: ['identity:verified'] });
    await t.db.withRole('app_lender', api(), (tx) => tx.query(sql`SELECT * FROM token_issue(${{ id: t.ids.uuid(), token_hash: hex(sha256('cat_c2')), token_type: 'consent',
      consent_id: c2.consentId, scope_tokens: ['identity:verified'], purpose_code: 'loan_evaluation', application_ref: c2.applicationRef, cnf_x5t_s256: 'thumb' }}::jsonb)`));
    await revokeConsent(t, a, c2);
    const after = await t.db.withRole('app_lender', api(), (tx) => tx.one<{ consent_status: string; revoked_at: Date | null }>(sql`SELECT * FROM token_lookup(${sha256('cat_c2')})`));
    expect(after.consent_status).toBe('revoked');
    expect(after.revoked_at).toBeInstanceOf(Date);
    // a token of another client is invisible
    expect(await t.db.withRole('app_lender', claims.lender(BANCOA.id, t.ids.uuid(), { actorType: 'api_client' }), (tx) =>
      tx.query(sql`SELECT * FROM token_lookup(${sha256('cat_income:verified')})`))).toEqual([]);
  });

  it('share_code_resolve answers the borrower and the open application only to a lender, never for unknown codes', async () => {
    const code = t.crypto.codeHmac('share:lender_lookup', 'K7M2-9QXD');
    await adminSql(t.db, `INSERT INTO share_codes (id, borrower_id, purpose, code_hmac, status, expires_at) VALUES ($1, $2, 'lender_lookup', $3, 'active', $4)`,
      [t.ids.uuid(), a.borrowerId, code, new Date(t.clock.now().getTime() + 86_400_000)]);
    const app = t.ids.uuid();
    await adminSql(t.db, `INSERT INTO loan_applications (id, lender_id, application_ref, borrower_id, consent_id, origin, opened_at) VALUES ($1, $2, $3, $4, $5, 'borrower_initiated', $6)`,
      [app, BANCOA.id, ca.applicationRef, a.borrowerId, ca.consentId, t.clock.now()]);
    const res = await t.db.withRole('app_lender', officer(), (tx) => tx.query(sql`SELECT * FROM share_code_resolve(${code})`));
    expect(res).toEqual([{ borrower_id: a.borrowerId, application_id: app }]);
    expect(await t.db.withRole('app_lender', officer(), (tx) => tx.query(sql`SELECT * FROM share_code_resolve(${t.crypto.codeHmac('share:lender_lookup', 'ZZZZ-ZZZZ')})`))).toEqual([]);
  });

  it('consent_append_completed needs a final decision; consent_append_system expires only after expires_at', async () => {
    const c = await grantConsent(t, a, { scopes: ['identity:verified'], days: 1 });
    const app = t.ids.uuid();
    await adminSql(t.db, `INSERT INTO loan_applications (id, lender_id, application_ref, borrower_id, consent_id, origin, opened_at) VALUES ($1, $2, $3, $4, $5, 'assisted', $6)`,
      [app, BANCOA.id, c.applicationRef, a.borrowerId, c.consentId, t.clock.now()]);
    const [g] = await adminSql<{ payload_canonical: Buffer }>(t.db, "SELECT payload_canonical FROM consent_ledger WHERE consent_id = $1 AND event_type = 'granted'", [c.consentId]);
    const base = JSON.parse((g as { payload_canonical: Buffer }).payload_canonical.toString('utf8')) as Record<string, unknown>;
    const done = { ...base, record_id: t.ids.uuid(), event_type: 'completed', reason_code: 'final_decision', actor: { type: 'lender_user', id: ana.id },
      confirmation: { method: 'lender_decision' }, occurred_at: t.clock.now().toISOString() };
    await expect(t.db.withRole('app_lender', officer({ consent_id: c.consentId }), (tx) => tx.query(sql`SELECT * FROM consent_append_completed(${done}::jsonb, ${jcs(done)})`)))
      .rejects.toThrow(/no final decision/);
    const expire = { ...base, record_id: t.ids.uuid(), event_type: 'expired', reason_code: 'expiry', actor: { type: 'system', id: null },
      confirmation: { method: 'system' }, occurred_at: t.clock.now().toISOString() };
    await expect(t.db.withRole('app_system', claims.system(), (tx) => tx.query(sql`SELECT * FROM consent_append_system(${expire}::jsonb, ${jcs(expire)})`)))
      .rejects.toThrow(/not yet expired/);
    await t.db.withRole('app_lender', officer({ consent_id: c.consentId }), async (tx) => {
      await tx.execute(sql`INSERT INTO lender_decisions (id, application_id, decision, reason_code, decided_by_type, decided_by_id, channel)
        VALUES (${t.ids.uuid()}, ${app}, 'rejected', 'REJ_CAPACITY', 'lender_user', ${ana.id}, 'portal')`);
      await tx.query(sql`SELECT * FROM consent_append_completed(${done}::jsonb, ${jcs(done)})`);
    });
    expect((await adminSql<{ status: string }>(t.db, 'SELECT status FROM consent_state WHERE consent_id = $1', [c.consentId]))[0]?.status).toBe('completed');
  });
});

describe('borrower, staff and public entry points', () => {
  it('consent requests: a targeted request is claimable only by its target; claim by code, then decline', async () => {
    const reqId = t.ids.uuid();
    const code = t.crypto.codeHmac('req', '482913');
    const now = t.clock.now();
    await t.db.withRole('app_lender', officer(), async (tx) => {
      await tx.execute(sql`INSERT INTO consent_requests (id, lender_id, branch_id, requested_by_user_id, mode, application_ref, requested_items,
          request_code_hmac, qr_nonce_hmac, expires_at, created_at)
        VALUES (${reqId}, ${BANCOA.id}, ${BANCOA.branches['16JUL'].id}, ${ana.id}, 'remote', 'PA-2026-009999', ${[{ scope: 'income:verified' }]}::jsonb,
          ${code}, ${sha256('nonce')}, ${new Date(now.getTime() + 15 * 60_000)}, ${now})`);
      await tx.query(sql`SELECT consent_request_target(${reqId}, ${{ phone_bidx: hex(t.crypto.bidx('phone', PERSONAS.borrowers.rosa.phone)) }}::jsonb)`);
    });
    // the officer never sees the target column
    await expect(t.db.withRole('app_lender', officer(), (tx) => tx.query(sql`SELECT target_borrower_id FROM consent_requests`))).rejects.toThrow(/permission denied/);
    expect(await t.db.withRole('app_borrower', borrowerClaims(a), (tx) => tx.query(sql`SELECT * FROM consent_request_claim(NULL, ${code}, 'code', 'J. M.')`))).toEqual([]);
    const claimed = await t.db.withRole('app_borrower', borrowerClaims(b), (tx) => tx.query<{ request_id: string; application_ref: string }>(
      sql`SELECT * FROM consent_request_claim(NULL, ${code}, 'code', 'R. C. · ***02')`));
    expect(claimed.map((r) => r.request_id)).toEqual([reqId]);
    const status = await t.db.withRole('app_lender', officer(), (tx) => tx.one<{ status: string; claimer_hint: string }>(sql`SELECT status, claimer_hint FROM consent_requests WHERE id = ${reqId}`));
    expect(status).toEqual({ status: 'claimed', claimer_hint: 'R. C. · ***02' });
    expect(await t.db.withRole('app_borrower', borrowerClaims(b), (tx) => tx.one(sql`SELECT consent_request_decline(${reqId}) AS ok`))).toEqual({ ok: true });
  });

  it('recovery_attest: a field agent attests with the right CI, never with a wrong one', async () => {
    await adminSql(t.db, `INSERT INTO borrower_identity (borrower_id, full_name_enc, ci_enc, ci_bidx, is_adult, identity_check_id, verified_at)
      VALUES ($1, '\\x01', '\\x01', $2, true, $3, $4)`, [b.borrowerId, t.crypto.bidx('ci', PERSONAS.borrowers.rosa.ci), t.ids.uuid(), t.clock.now()]);
    const rc = t.ids.uuid();
    await adminSql(t.db, `INSERT INTO recovery_cases (id, borrower_id, method, request_code_hmac, expires_at) VALUES ($1, $2, 'in_person_gremio', $3, $4)`,
      [rc, b.borrowerId, t.crypto.codeHmac('recovery', '111222'), new Date(t.clock.now().getTime() + 3_600_000)]);
    const field = claims.staff(PERSONAS.orgUsers.felix.id, 'field_agent');
    const attest = (ci: string) => t.db.withRole('app_staff', field, (tx) => tx.one<{ ok: boolean }>(
      sql`SELECT recovery_attest(${t.crypto.codeHmac('recovery', '111222')}, ${t.crypto.bidx('ci', ci)}, ${PERSONAS.orgs.platform.id}) AS ok`));
    expect(await attest('1234567')).toEqual({ ok: false });
    expect(await attest(`${PERSONAS.borrowers.rosa.ci} LP`)).toEqual({ ok: true });
    expect((await adminSql<{ status: string }>(t.db, 'SELECT status FROM recovery_cases WHERE id = $1', [rc]))[0]?.status).toBe('attested');
    await expect(t.db.withRole('app_staff', claims.staff(PERSONAS.orgUsers.sofia.id, 'support_agent'), (tx) =>
      tx.query(sql`SELECT recovery_attest(${Buffer.alloc(32)}, ${Buffer.alloc(32)}, NULL)`))).rejects.toThrow(/officers and field agents only/);
  });

  it('public complaints: create with a tracking number, track with the check code, confirm a pending one as the borrower', async () => {
    const id = t.ids.uuid();
    const trackingNo = await t.db.withRole('app_public', claims.public(), async (tx) => {
      const no = await t.ids.trackingNo(tx);
      await tx.query(sql`SELECT complaint_public_create(${{ id, tracking_no: no, check_code_hmac: hex(t.crypto.codeHmac(`complaint:${no}`, '7KQ2')), category: 'service',
        description_enc: '01', ack_due_at: '2026-10-13T14:00:00.000Z', response_due_at: '2026-10-19T14:00:00.000Z' }}::jsonb)`);
      return no;
    });
    const tracked = await t.db.withRole('app_public', claims.public(), (tx) => tx.query<{ status: string; events: { kind: string }[] }>(
      sql`SELECT * FROM complaint_public_track(${trackingNo}, ${t.crypto.codeHmac(`complaint:${trackingNo}`, '7kq2')})`));
    expect(tracked.map((r) => [r.status, r.events.map((e) => e.kind)])).toEqual([['received', ['created']]]);
    expect(await t.db.withRole('app_public', claims.public(), (tx) => tx.query(sql`SELECT * FROM complaint_public_track(${trackingNo}, ${Buffer.alloc(32)})`))).toEqual([]);
    const pending = t.ids.uuid();
    await adminSql(t.db, `INSERT INTO complaints (id, tracking_no, borrower_id, channel, category, status, received_at) VALUES ($1, 'RC-2026-000999', $2, 'web_app', 'other', 'pending_confirmation', $3)`,
      [pending, a.borrowerId, t.clock.now()]);
    expect(await t.db.withRole('app_borrower', borrowerClaims(b), (tx) => tx.one(sql`SELECT complaint_confirm(${{ complaint_id: pending }}::jsonb) AS id`))).toEqual({ id: null });
    expect(await t.db.withRole('app_borrower', borrowerClaims(a), (tx) => tx.one(sql`SELECT complaint_confirm(${{ complaint_id: pending }}::jsonb) AS id`))).toEqual({ id: pending });
  });

  it('promoter tickets: ticket_link links a fresh ticket once; promoter_ticket_list shows number, status and date only', async () => {
    const g = PERSONAS.orgs.gremio;
    await adminSql(t.db, 'INSERT INTO gremios (id, code, name, market_name) VALUES ($1, $2, $3, $4)', [g.id, g.code, g.displayName, g.market]);
    await adminSql(t.db, 'INSERT INTO promoter_tickets (id, ticket_no, gremio_id, promoter_user_id, created_at) VALUES ($1, $2, $3, $4, $5)',
      [t.ids.uuid(), '0042', g.id, PERSONAS.orgUsers.marta.id, t.clock.now()]);
    const link = () => t.db.withRole('app_borrower', borrowerClaims(a), (tx) => tx.one<{ id: string | null }>(sql`SELECT ticket_link(${g.code}, '0042') AS id`));
    expect((await link()).id).toMatch(/^[0-9a-f-]{36}$/);
    expect((await link()).id).toBeNull();
    const list = await t.db.withRole('app_public', claims.public({ promoter_user_id: PERSONAS.orgUsers.marta.id }), (tx) =>
      tx.query(sql`SELECT * FROM promoter_ticket_list(${PERSONAS.orgUsers.marta.id})`));
    expect(list).toEqual([{ ticket_no: '0042', status: 'started', created_on: '2026-10-12' }]);
    await expect(t.db.withRole('app_public', claims.public(), (tx) => tx.query(sql`SELECT * FROM promoter_ticket_list(${PERSONAS.orgUsers.marta.id})`)))
      .rejects.toThrow(/claim mismatch/);
  });

  it('public_verify_certificate: authentic with the code, not_verified for a bad code or unknown id, locked after 10 bad codes', async () => {
    const certId = t.ids.uuid();
    const now = t.clock.now();
    await adminSql(t.db, `INSERT INTO certificates (id, public_id, borrower_id, version, issue_reason, snapshot_enc, snapshot_hash, pdf_object_key, pdf_sha256,
        signer, certified, public_summary, issued_at, expires_at)
      VALUES ($1, 'CRT-7K2M9QXD3F', $2, 1, 'borrower_request', '\\x01', '\\x02', 'c/1', $3, 'dev_p12', false, '{"holder_initials":"J. M. Q.","ci_last3":"012"}', $4, $5)`,
      [certId, a.borrowerId, sha256('pdf'), now, new Date(now.getTime() + 30 * 86_400_000)]);
    await adminSql(t.db, `INSERT INTO share_codes (id, borrower_id, purpose, certificate_id, code_hmac, status, expires_at) VALUES ($1, $2, 'certificate_verify', $3, $4, 'active', $5)`,
      [t.ids.uuid(), a.borrowerId, certId, t.crypto.codeHmac('share:certificate_verify', 'K7M2-9QXD'), new Date(now.getTime() + 30 * 86_400_000)]);
    const verify = (pub: string, code: string, file?: Buffer) => t.db.withRole('app_public', claims.public(), (tx) => tx.one<{ result: string; file_match: boolean | null; public_summary: unknown }>(
      sql`SELECT * FROM public_verify_certificate(${pub}, ${t.crypto.codeHmac('share:certificate_verify', code)}, ${file ?? null}, 'web', NULL, 'Chrome')`));
    expect(await verify('CRT-7K2M9QXD3F', 'k7m2-9qxd', sha256('pdf'))).toMatchObject({ result: 'authentic', file_match: true });
    expect((await verify('CRT-0000000000', 'K7M2-9QXD')).result).toBe('not_verified');
    for (let i = 0; i < 10; i++) expect((await verify('CRT-7K2M9QXD3F', 'XXXX-XXXX')).result).toBe('not_verified');
    expect((await verify('CRT-7K2M9QXD3F', 'K7M2-9QXD')).result).toBe('locked');
    const rows = await adminSql<{ result: string }>(t.db, 'SELECT result FROM certificate_verifications ORDER BY at, id');
    expect(rows.map((r) => r.result)).toEqual(['authentic', ...Array(10).fill('bad_code'), 'locked']);
  });
});
