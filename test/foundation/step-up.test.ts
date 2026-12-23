// §6.1 step-up vs revoke (NN-8 foundation part): requireStepUp → /s/confirmar/:id → PIN then OTP on the same screen
// → a single-use proof bound to SHA-256(JCS({action, params})), this session and device, 10 min; cooling-off and
// staff-marked devices are refused. Revocation needs the PIN only (pin_proofs, 2 min, single use), also on a
// cooling-off device, and consent_append_revoke accepts it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_PIN } from '../../src/contracts/personas.ts';
import type { BorrowerId, Uuid } from '../../src/contracts/primitives.ts';
import { ROUTES } from '../../src/contracts/routes.ts';
import { issueStaffMarkerToken, stepUpActionHash, usePinProof } from '../../src/platform/auth/borrower/index.ts';
import { jcs } from '../../src/platform/crypto/jcs.ts';
import { sql } from '../../src/platform/db/index.ts';
import { adminSql, grantConsent, insertGrantee, type BorrowerFixture } from '../harness/index.ts';
import { loginNewDevice, mountTestAuthRoutes, parsed, signUp, takeCsrf } from '../harness/borrowerFlows.tsx';
import { openTestEdge, type TestEdge } from '../harness/edge.ts';

let t: TestEdge;
beforeAll(async () => {
  t = await openTestEdge();
  mountTestAuthRoutes(t);
  await insertGrantee(t.bob);
  // the consent-owned revoke page stand-in: PIN only → pin proof
  t.edge.apps.web.routes('consent').post(ROUTES.web.consentRevoke, { guard: 'borrower' }, async (c) => {
    const body = await c.req.parseBody();
    const r = await t.edge.borrowerAuth.service.pin.verify(c, { pin: String(body.pin ?? ''), purpose: 'consent.revoke' });
    return c.json({ ...r, csrf: c.var.csrfToken });
  });
});
afterAll(() => t.close());

describe('step-up (PIN + OTP)', () => {
  let b: ReturnType<TestEdge['browser']>;
  let id: BorrowerId;
  beforeAll(async () => { b = t.browser('web'); id = await signUp(t, b, '+59170000201'); });

  async function confirm(draft: string, pin: string = DEV_PIN): Promise<{ challengeId: string }> {
    const r = await b.post('/s/compartir', { draft });
    expect(r.status).toBe(303);
    const challengeId = (r.location as string).split('/').pop() as string;
    const page = await b.get(r.location as string);
    expect(page.text).toContain('Compartir tus datos con Banco A por 30 días');
    expect(page.text).toContain('name="pin"');
    const otpPage = await b.post(r.location as string, { pin });
    expect(otpPage.text).toContain('Te enviamos un código por WhatsApp');
    await t.runNotify();
    const code = t.outbox.otpFor('+59170000201') as string;
    const done = await b.post(r.location as string, { codigo: code });
    expect(done.status).toBe(303);
    expect(done.location).toBe('/s/compartir');
    return { challengeId };
  }

  it('without a proof the action redirects to /s/confirmar; PIN then OTP completes a proof the action consumes once', async () => {
    const { challengeId } = await confirm('draft-1');
    const ok = takeCsrf(b, await b.post('/s/compartir', { draft: 'draft-1' }));
    expect(ok.status).toBe(200);
    const j = parsed<{ stepUpId: string; actionHash: string }>(ok);
    expect(j.stepUpId).toBe(challengeId);
    expect(j.actionHash).toBe(stepUpActionHash('consent.grant', { draft: 'draft-1' }).toString('hex'));
    const row = (await adminSql<{ status: string; pin_verified_at: Date | null; otp_challenge_id: string | null; used_at: Date | null }>(t.bob.db,
      'SELECT status, pin_verified_at, otp_challenge_id, used_at FROM step_up_challenges WHERE id = $1', [challengeId]))[0];
    expect(row?.status).toBe('completed');
    expect(row?.pin_verified_at).not.toBeNull();
    expect(row?.otp_challenge_id).not.toBeNull();
    expect(row?.used_at).not.toBeNull();
    // single use: the next attempt needs a new confirmation
    expect((await b.post('/s/compartir', { draft: 'draft-1' })).status).toBe(303);
    const audit = await adminSql<{ action: string }>(t.bob.db, "SELECT action FROM audit_events WHERE subject_borrower_id = $1 AND action LIKE 'auth.borrower.stepup%'", [id]);
    expect(audit.map((a) => a.action)).toContain('auth.borrower.stepup.completed');
  });

  it('a proof is bound to the exact params (another draft needs its own) and expires after 10 min', async () => {
    await confirm('draft-2');
    expect((await b.post('/s/compartir', { draft: 'draft-3' })).status).toBe(303);
    await confirm('draft-4');
    t.clock.advance('11m');
    takeCsrf(b, await b.get('/s/inicio'));
    expect((await b.post('/s/compartir', { draft: 'draft-4' })).status).toBe(303);
  });

  it('a wrong PIN on the confirmation screen counts toward the lockout ladder; only app_auth can mark the PIN step', async () => {
    const r = await b.post('/s/compartir', { draft: 'draft-5' });
    const bad = await b.post(r.location as string, { pin: '000001' });
    expect(bad.status).toBe(400);
    expect(bad.text).toContain('El PIN no es correcto');
    const cred = await adminSql<{ failed_count: number }>(t.bob.db, 'SELECT failed_count FROM borrower_credentials WHERE borrower_id = $1', [id]);
    expect(cred[0]?.failed_count).toBe(1);
    const challengeId = (r.location as string).split('/').pop() as string;
    const sess = await adminSql<{ id: string; device_id: string }>(t.bob.db, 'SELECT id, device_id FROM borrower_sessions WHERE borrower_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1', [id]);
    await expect(t.bob.db.withRole('app_borrower', { request_id: 'req_t', borrower_id: id, session_id: sess[0]?.id as string, device_id: sess[0]?.device_id as string, actor_type: 'borrower' },
      (tx) => tx.execute(sql`UPDATE step_up_challenges SET pin_verified_at = now() WHERE id = ${challengeId}`))).rejects.toThrow(/permission denied/);
  });
});

describe('revoke = PIN only, also on a cooling-off device', () => {
  it('a new (cooling-off) device cannot step up but gets a PIN proof that consent_append_revoke accepts once', async () => {
    const a = t.browser('web');
    const id = await signUp(t, a, '+59170000202');
    await adminSql(t.bob.db, "UPDATE borrowers SET status = 'active', kyc_status = 'verified' WHERE id = $1", [id]);
    const sa = (await adminSql<{ id: Uuid; device_id: Uuid; device_hash: Buffer }>(t.bob.db, `SELECT s.id, s.device_id, d.device_hash FROM borrower_sessions s
      JOIN borrower_devices d ON d.id = s.device_id WHERE s.borrower_id = $1 AND s.revoked_at IS NULL ORDER BY s.created_at DESC LIMIT 1`, [id]))[0] as { id: Uuid; device_id: Uuid; device_hash: Buffer };
    const fixture: BorrowerFixture = { borrowerId: id, deviceId: sa.device_id, sessionId: sa.id, deviceHash: sa.device_hash };
    const consent = await grantConsent(t.bob, fixture);

    const phone = t.browser('web', { userAgent: 'Mozilla/5.0 (Linux; Android 13) Chrome/122.0 Mobile' });
    expect(parsed(await loginNewDevice(t, phone, '+59170000202'))).toMatchObject({ ok: true });
    const refused = await phone.post('/s/compartir', { draft: 'x' });
    expect(refused.status).toBe(403);                                    // no step-up on a cooling-off device
    const proof = parsed<{ ok: boolean; pinProofId: string }>(takeCsrf(phone, await phone.post(`/s/mis-datos/consentimientos/${consent.consentId}/cancelar`, { pin: DEV_PIN })));
    expect(proof.ok).toBe(true);
    const row = (await adminSql<{ purpose: string; created_at: Date; expires_at: Date }>(t.bob.db, 'SELECT purpose, created_at, expires_at FROM pin_proofs WHERE id = $1', [proof.pinProofId]))[0];
    expect(row?.purpose).toBe('consent.revoke');
    expect((row?.expires_at.getTime() ?? 0) - (row?.created_at.getTime() ?? 0)).toBe(120_000);
    // revoke with the cooling-off device's session + the proof: no OTP, no step-up
    const sb = (await adminSql<{ id: Uuid; device_id: Uuid }>(t.bob.db, `SELECT s.id, s.device_id FROM borrower_sessions s JOIN borrower_devices d ON d.id = s.device_id
      WHERE s.borrower_id = $1 AND s.revoked_at IS NULL AND d.status = 'cooling_off'`, [id]))[0] as { id: Uuid; device_id: Uuid };
    const granted = await adminSql<{ payload_canonical: Buffer }>(t.bob.db, "SELECT payload_canonical FROM consent_ledger WHERE consent_id = $1 AND event_type = 'granted'", [consent.consentId]);
    const base = JSON.parse((granted[0] as { payload_canonical: Buffer }).payload_canonical.toString('utf8')) as Record<string, unknown>;
    const rec = { ...base, record_id: t.bob.ids.uuid(), event_type: 'revoked', reason_code: 'borrower_request', confirmation: { method: 'pin' },
      actor: { type: 'borrower', id }, occurred_at: t.clock.now().toISOString() };
    const claims = { request_id: 'req_t', borrower_id: id, session_id: sb.id, device_id: sb.device_id, actor_type: 'borrower' as const, pin_proof_id: proof.pinProofId };
    await t.bob.db.withRole('app_borrower', claims, (tx) => tx.one(sql`SELECT o_seq FROM consent_append_revoke(${rec}::jsonb, ${jcs(rec)})`));
    const st = await adminSql<{ status: string }>(t.bob.db, 'SELECT status FROM consent_state WHERE consent_id = $1', [consent.consentId]);
    expect(st[0]?.status).toBe('revoked');
    // the proof is spent
    await expect(t.bob.db.withRole('app_borrower', claims, (tx) => usePinProof(tx, { pinProofId: proof.pinProofId as Uuid, purpose: 'consent.revoke', borrowerId: id,
      deviceId: sb.device_id, sessionId: sb.id, now: t.clock.now() }))).rejects.toThrow();
  });
});

describe('staff-device marker', () => {
  it('a marked browser cannot consent or step up (A29); the marker token is single use', async () => {
    const b = t.browser('web');
    const id = await signUp(t, b, '+59170000203');
    const token = issueStaffMarkerToken(t.bob.kms, t.clock, '0192e0f1-0000-7000-8000-000000000001');
    const next = encodeURIComponent('http://localhost:3100/p/inicio');
    const mark = await b.get(`/_marcar-equipo?t=${token}&next=${next}`);
    expect(mark.status).toBe(303);
    expect(mark.location).toBe('http://localhost:3100/p/inicio');
    expect(mark.setCookies.some((s) => s.startsWith('__Host-pa_staffdev=') && /Max-Age=2592000/.test(s))).toBe(true);
    expect((await t.browser('web').get(`/_marcar-equipo?t=${token}&next=${next}`)).status).toBe(404);
    expect(parsed(takeCsrf(b, await b.get('/s/inicio')))).toMatchObject({ borrowerId: id, staffMarked: true });
    const page = await b.get('/s/compartir');
    expect(page.status).toBe(403);
    expect(page.text).toContain('Este equipo es de la entidad');
    expect((await b.post('/s/compartir', { draft: 'x' })).status).toBe(403);
    expect(t.alerts.some((a) => a.rule === 'A29')).toBe(true);
    const challenges = await adminSql(t.bob.db, 'SELECT 1 FROM step_up_challenges WHERE borrower_id = $1', [id]);
    expect(challenges).toHaveLength(0);
  });
});
