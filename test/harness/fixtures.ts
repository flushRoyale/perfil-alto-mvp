// Synthetic row fixtures for migrated test planes (superuser inserts + the real SQL entry points). Persona ids come
// from src/contracts/personas.ts; nothing here is used outside tests. Modules build their own production flows.
import { randomBytes } from 'node:crypto';
import { PERSONAS } from '../../src/contracts/personas.ts';
import type { BorrowerId } from '../../src/contracts/primitives.ts';
import { sha256 } from '../../src/platform/crypto/hash.ts';
import { jcs } from '../../src/platform/crypto/jcs.ts';
import { sql } from '../../src/platform/db/sql.ts';
import { adminSql } from './db.ts';
import { claims, type TestPlane } from './plane.ts';

export const BANCOA = PERSONAS.orgs.bancoa;
const DEFAULT_REQUEST = {
  required: ['identity:verified', 'income:verified', 'obligations:self_reported', 'essentials:self_reported', 'ceiling:derived'],
  optional: ['income:self_reported', 'business:self_reported', 'obligations:verified', 'certificate:signed'],
};

/** The Banco A grantee and its two branches (reference copies of the control plane). */
export async function insertGrantee(t: TestPlane, lender: { id: string; code: string; displayName: string } = BANCOA): Promise<void> {
  await adminSql(t.db, `INSERT INTO grantees (lender_id, code, display_name, default_request, webhook_enabled) VALUES ($1, $2, $3, $4, true)
    ON CONFLICT DO NOTHING`, [lender.id, lender.code, lender.displayName, DEFAULT_REQUEST]);
  if (lender.id === BANCOA.id) {
    for (const [code, b] of Object.entries(BANCOA.branches)) {
      await adminSql(t.db, 'INSERT INTO grantee_branches (id, lender_id, code, name, city) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
        [b.id, lender.id, code, b.name, 'El Alto']);
    }
  }
}

export interface BorrowerFixture { borrowerId: BorrowerId; deviceId: string; sessionId: string; deviceHash: Buffer }

/** An active borrower with its DEK (created as app_auth, like signup), a consent-capable first device and a session. */
export async function insertBorrower(t: TestPlane, o: { id?: string; phone?: string; status?: string } = {}): Promise<BorrowerFixture> {
  const borrowerId = (o.id ?? t.ids.uuid()) as BorrowerId;
  const phone = o.phone ?? `+5917${String(randomBytes(4).readUInt32BE(0) % 10_000_000).padStart(7, '0')}`;
  const now = t.clock.now();
  await adminSql(t.db, `INSERT INTO borrowers (id, status, phone_enc, phone_bidx, onboarding_step, kyc_status, created_at, updated_at)
    VALUES ($1, $2, '\\x00'::bytea, $3, 'done', 'verified', $4, $4)`, [borrowerId, o.status ?? 'active', t.crypto.bidxFor(t.plane, 'phone', phone), now]);
  await t.db.withRole('app_auth', claims.auth(), (tx) => t.crypto.createBorrowerKey(tx, borrowerId));
  const phoneEnc = await t.db.withRole('app_system', claims.system(), async (tx) => {
    const enc = await t.crypto.seal(tx, { table: 'borrowers', column: 'phone_enc', rowId: borrowerId, owner: { borrowerId } }, phone);
    await tx.execute(sql`UPDATE borrowers SET phone_enc = ${enc} WHERE id = ${borrowerId}`);
    return enc;
  });
  void phoneEnc;
  const deviceId = t.ids.uuid();
  const sessionId = t.ids.uuid();
  const deviceHash = t.crypto.bidxFor(t.plane, 'device', randomBytes(32).toString('base64url'));
  const bound = new Date(now.getTime() - 2 * 86_400_000);
  await adminSql(t.db, `INSERT INTO borrower_devices (id, borrower_id, device_hash, status, first_device, bound_at, consent_capable_at)
    VALUES ($1, $2, $3, 'trusted', true, $4, $4)`, [deviceId, borrowerId, deviceHash, bound]);
  await adminSql(t.db, `INSERT INTO borrower_sessions (id, borrower_id, device_id, token_hash, auth_method, created_at, idle_expires_at, absolute_expires_at)
    VALUES ($1, $2, $3, $4, 'pin', $5, $6, $7)`,
    [sessionId, borrowerId, deviceId, sha256(randomBytes(32)), now, new Date(now.getTime() + 15 * 60_000), new Date(now.getTime() + 12 * 3_600_000)]);
  return { borrowerId, deviceId, sessionId, deviceHash };
}

export const borrowerClaims = (b: BorrowerFixture, extra: Parameters<typeof claims.borrower>[1] = {}) =>
  claims.borrower(b.borrowerId, { sessionId: b.sessionId, deviceId: b.deviceId, ...extra });

/** A completed PIN+OTP step-up bound to `actionHash` (as the foundation /s/confirmar page would leave it). */
export async function insertCompletedStepUp(t: TestPlane, b: BorrowerFixture, action: string, actionHash: Buffer): Promise<string> {
  const id = t.ids.uuid();
  const now = t.clock.now();
  await adminSql(t.db, `INSERT INTO step_up_challenges (id, borrower_id, session_id, device_id, action, action_hash, summary_es, return_to,
      status, pin_verified_at, otp_challenge_id, created_at, expires_at, completed_at)
    VALUES ($1, $2, $3, $4, $5, $6, 'Compartir tus datos', '/s/compartir', 'completed', $7, $8, $7, $9, $7)`,
    [id, b.borrowerId, b.sessionId, b.deviceId, action, actionHash, now, t.ids.uuid(), new Date(now.getTime() + 10 * 60_000)]);
  return id;
}

export interface ConsentRecordInput {
  consentId: string; eventType: 'granted' | 'revoked' | 'expired' | 'completed'; borrowerId: string;
  purpose: 'loan_evaluation' | 'repayment_reporting' | 'rebuild_referral' | 'bancoa_data_pull';
  scopes: readonly string[]; occurredAt: Date; expiresAt: Date; draftHash: string; confirmation: Record<string, unknown>;
  actor: { type: 'borrower' | 'lender_user' | 'api_client' | 'system'; id: string | null }; reasonCode?: string | null;
  parentConsentId?: string | null; applicationRef?: string | null; recordId: string; lender?: { id: string; code: string; displayName: string };
}

/** A §7.2 consent record (all keys present; end records copy the grant's identity, text and duration). */
export function consentRecord(i: ConsentRecordInput): Record<string, unknown> {
  const lender = i.lender ?? BANCOA;
  const direction = i.purpose === 'loan_evaluation' ? 'outbound' : 'inbound';
  const textKind = i.purpose === 'loan_evaluation' ? 'consent_loan_evaluation' : i.purpose === 'repayment_reporting'
    ? 'consent_repayment_reporting' : i.purpose === 'rebuild_referral' ? 'consent_rebuild_referral' : 'auth_bancoa_pull';
  return {
    v: 1, record_id: i.recordId, consent_id: i.consentId, event_type: i.eventType, direction, borrower_id: i.borrowerId,
    lender: { id: lender.id, code: lender.code, display_name: lender.displayName },
    parent_consent_id: i.parentConsentId ?? null,
    purpose: { code: i.purpose, application_ref: i.applicationRef ?? null, text_es: `Evaluar tu solicitud de crédito N° ${i.applicationRef ?? '-'}` },
    scopes: [...i.scopes].sort(),
    duration: { days: 30, one_application: true, expires_at: i.expiresAt.toISOString() },
    text: { kind: textKind, version: '1.0.0', sha256: sha256(textKind).toString('hex') },
    draft_hash: i.draftHash, confirmation: i.confirmation, actor: i.actor, reason_code: i.reasonCode ?? null,
    occurred_at: i.occurredAt.toISOString(),
  };
}

export interface GrantedConsent { consentId: string; childIds: string[]; stepUpId: string; applicationRef: string; seq: number }

/** Grants a loan_evaluation consent (plus optional child consents) through consent_append_grant as the borrower. */
export async function grantConsent(t: TestPlane, b: BorrowerFixture, o: {
  scopes?: readonly string[]; children?: readonly ('repayment_reporting' | 'rebuild_referral')[]; days?: number; applicationRef?: string;
} = {}): Promise<GrantedConsent> {
  const scopes = o.scopes ?? ['identity:verified', 'income:verified', 'obligations:self_reported', 'essentials:self_reported', 'ceiling:derived'];
  const applicationRef = o.applicationRef ?? `PA-2026-${String(randomBytes(3).readUIntBE(0, 3) % 1_000_000).padStart(6, '0')}`;
  const consentId = t.ids.uuid();
  const actionHash = sha256(jcs({ action: 'consent.grant', params: { consent_id: consentId, scopes: [...scopes].sort(), application_ref: applicationRef } }));
  const stepUpId = await insertCompletedStepUp(t, b, 'consent.grant', actionHash);
  const now = t.clock.now();
  const expiresAt = new Date(now.getTime() + (o.days ?? 30) * 86_400_000);
  const confirmation = { method: 'pin+otp', step_up_id: stepUpId, session_id: b.sessionId, otp_channel: 'whatsapp',
    device: { id: b.deviceId, first_device: true } };
  const childIds: string[] = [];
  const seq = await t.db.withRole('app_borrower', borrowerClaims(b, { step_up_id: stepUpId }), async (tx) => {
    const rec = consentRecord({ consentId, recordId: t.ids.uuid(), eventType: 'granted', borrowerId: b.borrowerId, purpose: 'loan_evaluation',
      scopes, occurredAt: now, expiresAt, draftHash: actionHash.toString('hex'), confirmation, actor: { type: 'borrower', id: b.borrowerId },
      applicationRef });
    const r = await tx.one<{ o_seq: number }>(sql`SELECT o_seq FROM consent_append_grant(${rec}::jsonb, ${jcs(rec)})`);
    for (const purpose of o.children ?? []) {
      const childId = t.ids.uuid();
      const childScopes = purpose === 'repayment_reporting' ? ['repayments:report'] : ['referral:create'];
      const child = consentRecord({ consentId: childId, recordId: t.ids.uuid(), eventType: 'granted', borrowerId: b.borrowerId, purpose,
        scopes: childScopes, occurredAt: now, expiresAt: new Date(expiresAt.getTime() + 30 * 86_400_000), draftHash: actionHash.toString('hex'),
        confirmation, actor: { type: 'borrower', id: b.borrowerId }, parentConsentId: consentId, applicationRef });
      await tx.one(sql`SELECT o_seq FROM consent_append_grant(${child}::jsonb, ${jcs(child)})`);
      childIds.push(childId);
    }
    return Number(r.o_seq);
  });
  return { consentId, childIds, stepUpId, applicationRef, seq };
}

/** A single-use PIN proof (as PinService would write it after a correct PIN). */
export async function insertPinProof(t: TestPlane, b: BorrowerFixture, purpose = 'consent.revoke'): Promise<string> {
  const id = t.ids.uuid();
  const now = t.clock.now();
  await adminSql(t.db, `INSERT INTO pin_proofs (id, borrower_id, device_id, session_id, purpose, created_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [id, b.borrowerId, b.deviceId, b.sessionId, purpose, now, new Date(now.getTime() + 2 * 60_000)]);
  return id;
}

/** Revokes a consent with the PIN (consent_append_revoke as the borrower); children end through the trigger. */
export async function revokeConsent(t: TestPlane, b: BorrowerFixture, c: GrantedConsent): Promise<void> {
  const proof = await insertPinProof(t, b);
  const granted = await adminSql<{ payload_canonical: Buffer }>(t.db, 'SELECT payload_canonical FROM consent_ledger WHERE consent_id = $1 AND event_type = $2',
    [c.consentId, 'granted']);
  const base = JSON.parse((granted[0] as { payload_canonical: Buffer }).payload_canonical.toString('utf8')) as Record<string, unknown>;
  const rec = { ...base, record_id: t.ids.uuid(), event_type: 'revoked', reason_code: 'borrower_request', confirmation: { method: 'pin' },
    actor: { type: 'borrower', id: b.borrowerId }, occurred_at: t.clock.now().toISOString() };
  await t.db.withRole('app_borrower', borrowerClaims(b, { pin_proof_id: proof }), (tx) =>
    tx.one(sql`SELECT o_seq FROM consent_append_revoke(${rec}::jsonb, ${jcs(rec)})`));
}
