// Consent ledger helpers (§7.2-7.13): draft params and hash, the exact record, append through the SQL entry points
// (which check the step-up / PIN proof, the device, the account and the chain), the signed receipt (Ed25519 with the
// plane's ledger key, receipt_append), the domain event, the webhook and the borrower notification - all in the
// caller's transaction, so a failure leaves nothing behind.
import type { PlatformServices, Tx } from '../../contracts/platform.ts';
import type { BorrowerId, ConsentId, Uuid } from '../../contracts/primitives.ts';
import type { ConsentEndReason, OutboundScope, PurposeCode } from '../../contracts/vocab.ts';
import { stepUpActionHash } from '../../platform/auth/borrower/index.ts';
import { sql } from '../../platform/db/sql.ts';
import { enqueueWebhook } from '../../platform/webhooks/index.ts';

export const TEXT_KIND = 'consent_loan_evaluation' as const;
export const DURATION_DAYS = 30;

export interface DraftParams {
  draft_id: string; lender_id: string; branch_id: string | null; request_id: string | null; purpose_code: PurposeCode; application_ref: string;
  scopes: string[]; extras: { repayment_reporting: boolean; rebuild_referral: boolean }; duration_days: number; one_application: boolean;
  texts: Record<string, { version: string; sha256: string }>;
}
export const draftHash = (p: DraftParams): Buffer => stepUpActionHash('consent.grant', p as unknown as Record<string, unknown>);
export const purposeTextEs = (ref: string): string => `Evaluar tu solicitud de crédito N° ${ref}`;

export interface LedgerRecord extends Record<string, unknown> {
  v: 1; record_id: string; consent_id: string; event_type: 'granted' | 'revoked' | 'expired' | 'completed'; direction: 'outbound' | 'inbound';
  borrower_id: string; lender: { id: string; code: string; display_name: string }; parent_consent_id: string | null;
  purpose: { code: PurposeCode; application_ref: string | null; text_es: string }; scopes: string[];
  duration: { days: number; one_application: boolean; expires_at: string }; text: { kind: string; version: string; sha256: string };
  draft_hash: string; confirmation: Record<string, unknown>; actor: { type: 'borrower' | 'system' | 'lender_user' | 'api_client'; id: string | null };
  reason_code: ConsentEndReason | null; occurred_at: string;
}

export function grantRecord(i: {
  recordId: Uuid; consentId: ConsentId; borrowerId: BorrowerId; lender: { id: string; code: string; displayName: string }; params: DraftParams;
  draftHashHex: string; expiresAt: Date; occurredAt: Date; confirmation: Record<string, unknown>;
}): LedgerRecord {
  const text = i.params.texts[TEXT_KIND] as { version: string; sha256: string };
  return {
    v: 1, record_id: i.recordId, consent_id: i.consentId, event_type: 'granted', direction: 'outbound', borrower_id: i.borrowerId,
    lender: { id: i.lender.id, code: i.lender.code, display_name: i.lender.displayName }, parent_consent_id: null,
    purpose: { code: 'loan_evaluation', application_ref: i.params.application_ref, text_es: purposeTextEs(i.params.application_ref) },
    scopes: [...i.params.scopes].sort(),
    duration: { days: i.params.duration_days, one_application: i.params.one_application, expires_at: i.expiresAt.toISOString() },
    text: { kind: TEXT_KIND, version: text.version, sha256: text.sha256 },
    draft_hash: i.draftHashHex, confirmation: i.confirmation, actor: { type: 'borrower', id: i.borrowerId }, reason_code: null,
    occurred_at: i.occurredAt.toISOString(),
  };
}

/** An end record copies the grant's identity, purpose, scopes, duration and text (§7.2). */
export function endRecord(granted: LedgerRecord, e: { recordId: Uuid; eventType: 'revoked' | 'expired' | 'completed'; reason: ConsentEndReason;
  actor: LedgerRecord['actor']; confirmation: Record<string, unknown>; occurredAt: Date }): LedgerRecord {
  return { ...granted, record_id: e.recordId, event_type: e.eventType, reason_code: e.reason, actor: e.actor, confirmation: e.confirmation,
    occurred_at: e.occurredAt.toISOString() };
}

export async function grantedRecordOf(tx: Tx, consentId: string): Promise<LedgerRecord | null> {
  const r = await tx.maybeOne<{ payload_canonical: Buffer }>(sql`SELECT payload_canonical FROM consent_ledger WHERE consent_id = ${consentId} AND event_type = 'granted'`);
  return r ? (JSON.parse(r.payload_canonical.toString('utf8')) as LedgerRecord) : null;
}

type AppendFn = 'consent_append_grant' | 'consent_append_revoke' | 'consent_append_system' | 'consent_append_completed';
export async function appendRecord(tx: Tx, p: PlatformServices, fn: AppendFn, rec: LedgerRecord): Promise<{ seq: number; recordHashHex: string }> {
  const payload = p.crypto.jcs(rec);
  const call = fn === 'consent_append_grant' ? sql`SELECT o_seq, o_hash FROM consent_append_grant(${rec}::jsonb, ${payload})`
    : fn === 'consent_append_revoke' ? sql`SELECT o_seq, o_hash FROM consent_append_revoke(${rec}::jsonb, ${payload})`
      : fn === 'consent_append_system' ? sql`SELECT o_seq, o_hash FROM consent_append_system(${rec}::jsonb, ${payload})`
        : sql`SELECT o_seq, o_hash FROM consent_append_completed(${rec}::jsonb, ${payload})`;
  const r = await tx.one<{ o_seq: number | string; o_hash: Buffer }>(call);
  return { seq: Number(r.o_seq), recordHashHex: r.o_hash.toString('hex') };
}

/** Signed receipt of one ledger row (§7.13): JCS {consent_id, ledger_seq, receipt_code, record_hash}, Ed25519 ledger key. */
export async function issueReceipt(tx: Tx, p: PlatformServices, i: { consentId: string; seq: number; recordHashHex: string; eventType: LedgerRecord['event_type'];
  borrowerId: string }): Promise<string> {
  const code = p.ids.shortCode();
  const payload = p.crypto.jcs({ consent_id: i.consentId, ledger_seq: i.seq, receipt_code: code, record_hash: i.recordHashHex });
  const sig = p.planes.webPlane().kms.sign('ledger', payload);
  await tx.one(sql`SELECT receipt_append(${{ id: p.ids.uuid(), receipt_code: code, consent_id: i.consentId, ledger_seq: i.seq, event_type: i.eventType,
    borrower_id: i.borrowerId, payload: payload.toString('hex'), signature: sig.signature.toString('hex'), key_id: sig.keyId }}::jsonb) AS id`);
  return code;
}

/** Event + webhook + notification after a grant or an end, in the same transaction. */
export async function afterLedger(tx: Tx, p: PlatformServices, rec: LedgerRecord, receiptCode: string, o: { notify: boolean }): Promise<void> {
  const lenderId = rec.lender.id;
  const base = { consent_id: rec.consent_id as Uuid, borrower_id: rec.borrower_id as Uuid, lender_id: lenderId as Uuid, purpose_code: rec.purpose.code };
  let eventId: Uuid;
  if (rec.event_type === 'granted') {
    eventId = await p.events.emit(tx, 'consent.granted', { ...base, direction: rec.direction, parent_consent_id: rec.parent_consent_id as Uuid | null,
      scope_tokens: rec.scopes as OutboundScope[], application_ref: rec.purpose.application_ref, request_id: null });
  } else if (rec.event_type === 'revoked') {
    eventId = await p.events.emit(tx, 'consent.revoked', { ...base, reason_code: rec.reason_code as ConsentEndReason });
  } else if (rec.event_type === 'expired') {
    eventId = await p.events.emit(tx, 'consent.expired', base);
  } else {
    eventId = await p.events.emit(tx, 'consent.completed', { ...base, reason_code: rec.reason_code as ConsentEndReason });
  }
  if (rec.event_type !== 'completed' && p.reference.grantee(lenderId as never).webhookEnabled) {
    const reason = rec.reason_code === 'device_compromise' ? 'borrower_request' : rec.reason_code;   // §6.1: the webhook never reveals the safety path
    await enqueueWebhook(tx, p.jobs, { id: p.ids.uuid(), lenderId: lenderId as never, eventId, eventType: `consent.${rec.event_type}` as 'consent.granted',
      consentId: rec.consent_id as ConsentId, payload: { consent_id: rec.consent_id, purpose: rec.purpose.code, application_ref: rec.purpose.application_ref,
        scopes: rec.scopes, expires_at: rec.duration.expires_at, reason_code: reason } });
  }
  if (o.notify && (rec.event_type === 'granted' || rec.event_type === 'revoked')) {
    const link = await p.notify.shortLink(tx, rec.borrower_id as BorrowerId, `/s/mis-datos/recibos/${receiptCode}`);
    await p.notify.enqueue(tx, { templateId: rec.event_type === 'granted' ? 'CONSENT_GRANTED' : 'CONSENT_REVOKED',
      params: { lender_name: rec.lender.display_name, short_link: link }, to: { borrowerId: rec.borrower_id as BorrowerId },
      dedupeKey: `consent_${rec.event_type}:${rec.consent_id}` });
  }
  await p.audit.append(tx, { action: `consent.${rec.event_type}`, outcome: 'success',
    actor: rec.actor.type === 'borrower' ? { type: 'borrower', id: rec.borrower_id } : { type: 'system' },
    subjectBorrowerId: rec.borrower_id as BorrowerId, consentId: rec.consent_id as ConsentId, purposeCode: rec.purpose.code, dataScopes: rec.scopes,
    ...(rec.reason_code ? { reasonCode: rec.reason_code } : {}), details: { receipt_code: receiptCode } });
}
