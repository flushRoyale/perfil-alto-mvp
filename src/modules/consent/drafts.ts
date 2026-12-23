// Consent drafts (§10.6, §7.2): what the borrower can share, the draft row, its params and hash, and the grant itself.
// Used by the share pages and by the seed, so both go through the same ledger path.
import { AppError } from '../../contracts/errors.ts';
import type { BorrowerCtx, StepUpProof } from '../../contracts/http.ts';
import { PERSONAS } from '../../contracts/personas.ts';
import type { PlatformServices, Tx } from '../../contracts/platform.ts';
import type { ConsentId, LenderId, Uuid } from '../../contracts/primitives.ts';
import { SCOPES, type OutboundScope } from '../../contracts/vocab.ts';
import { isPgError } from '../../platform/db/errors.ts';
import { sql } from '../../platform/db/sql.ts';
import { DURATION_DAYS, TEXT_KIND, afterLedger, appendRecord, draftHash, grantRecord, issueReceipt, type DraftParams } from './ledger.ts';

export const BANCOA = PERSONAS.orgs.bancoa.id as LenderId;
export const UNBUILT: readonly OutboundScope[] = ['ceiling:derived', 'certificate:signed'];   // outputs module postponed (DESIGN §27.2)

export interface DraftItem { scope: OutboundScope; required: boolean; selected: boolean; available: boolean }
export interface DraftRow {
  id: Uuid; lender_id: LenderId; application_ref: string; items: DraftItem[]; extras: DraftParams['extras']; duration_days: number; one_application: boolean;
  text_versions: DraftParams['texts']; draft_hash: Buffer; rendered_at: Date | null; status: string; expires_at: Date;
}

export const paramsOf = (d: Pick<DraftRow, 'id' | 'lender_id' | 'application_ref' | 'items' | 'extras' | 'duration_days' | 'one_application' | 'text_versions'>): DraftParams => ({
  draft_id: d.id, lender_id: d.lender_id, branch_id: null, request_id: null, purpose_code: 'loan_evaluation', application_ref: d.application_ref,
  scopes: d.items.filter((i) => i.selected && i.available).map((i) => i.scope).sort(), extras: d.extras, duration_days: d.duration_days,
  one_application: d.one_application, texts: d.text_versions,
});

/** What this borrower has, per scope (app_borrower; the outputs scopes are never available in the MVP). */
export async function availability(tx: Tx, b: Pick<BorrowerCtx, 'borrowerId' | 'kycStatus'>): Promise<Set<OutboundScope>> {
  const has = async (q: ReturnType<typeof sql>): Promise<boolean> => (await tx.query(q)).length > 0;
  const out = new Set<OutboundScope>(['obligations:self_reported', 'essentials:self_reported']);
  if (b.kycStatus === 'verified') out.add('identity:verified');
  if (await has(sql`SELECT 1 FROM data_items WHERE borrower_id = ${b.borrowerId} AND item_type LIKE 'income.%' AND tier = 'verified' AND status = 'active' LIMIT 1`)) out.add('income:verified');
  if (await has(sql`SELECT 1 FROM data_items WHERE borrower_id = ${b.borrowerId} AND item_type LIKE 'income.%' AND evidence = 'document_attached' AND status = 'active' LIMIT 1`)) out.add('income:self_reported');
  if (await has(sql`SELECT 1 FROM obligations WHERE borrower_id = ${b.borrowerId} AND tier = 'verified' AND status = 'active' LIMIT 1`)) out.add('obligations:verified');
  if (await has(sql`SELECT 1 FROM borrower_business WHERE borrower_id = ${b.borrowerId}`)) out.add('business:self_reported');
  return out;
}

export async function loadDraft(tx: Tx, draftId: string): Promise<DraftRow | null> {
  return tx.maybeOne<DraftRow>(sql`SELECT id, lender_id, application_ref, items, extras, duration_days, one_application, text_versions, draft_hash, rendered_at,
    status, expires_at FROM consent_drafts WHERE id = ${draftId}`);
}
export const liveDraft = (d: DraftRow | null, now: Date): d is DraftRow => !!d && ['open', 'step_up'].includes(d.status) && d.expires_at > now;

/** A new draft with the lender's default request (required items on, optional_on items on), a new application ref. */
export async function createDraft(tx: Tx, p: PlatformServices, b: Pick<BorrowerCtx, 'borrowerId' | 'kycStatus'>, lenderId: LenderId = BANCOA): Promise<DraftRow> {
  const grantee = p.reference.grantee(lenderId);
  const have = await availability(tx, b);
  const ok = (s: OutboundScope): boolean => have.has(s) && !UNBUILT.includes(s);
  const items: DraftItem[] = [
    ...grantee.defaultRequest.required.map((s) => ({ scope: s, required: true, available: ok(s), selected: ok(s) })),
    ...grantee.defaultRequest.optional.map((s) => ({ scope: s, required: false, available: ok(s), selected: ok(s) && SCOPES[s].bancoaDefault === 'optional_on' })),
  ];
  const text = p.legal.current(TEXT_KIND);
  const now = p.clock.now();
  const d: DraftRow = { id: p.ids.uuid(), lender_id: lenderId, application_ref: await p.ids.applicationRef(tx), items, extras: { repayment_reporting: false, rebuild_referral: false },
    duration_days: DURATION_DAYS, one_application: true, text_versions: { [TEXT_KIND]: { version: text.version, sha256: text.bodySha256Hex } },
    draft_hash: Buffer.alloc(0), rendered_at: null, status: 'open', expires_at: new Date(now.getTime() + 30 * 60_000) };
  d.draft_hash = draftHash(paramsOf(d));
  await tx.execute(sql`INSERT INTO consent_drafts (id, borrower_id, lender_id, purpose_code, application_ref, items, extras, duration_days, one_application,
      text_versions, draft_hash, status, created_at, expires_at)
    VALUES (${d.id}, ${b.borrowerId}, ${lenderId}, 'loan_evaluation', ${d.application_ref}, ${JSON.stringify(items)}::jsonb, ${JSON.stringify(d.extras)}::jsonb,
      ${d.duration_days}, true, ${JSON.stringify(d.text_versions)}::jsonb, ${d.draft_hash}, 'open', ${now}, ${d.expires_at})`);
  return d;
}

/** Maps the ledger's refusals (P0001 'consent: …') to the Spanish messages of §10.6. */
export function ledgerError(e: unknown): never {
  const m = isPgError(e) ? String((e as { message?: string }).message ?? '') : '';
  if (m.includes('device velocity')) throw new AppError('consent.device_velocity', 403, 'err.consent.device_velocity');
  if (m.includes('account on hold')) throw new AppError('consent.account_on_hold', 403, 'err.consent.account_on_hold');
  if (m.includes('device not allowed')) throw new AppError('consent.device_cooling_off', 403, 'err.consent.device_cooling_off');
  if (m.includes('step-up')) throw new AppError('consent.step_up_invalid', 403, 'err.consent.step_up_invalid');
  throw e;
}

/** The grant (app_borrower tx with claim step_up_id = proof.id): ledger record, receipt, draft granted, event/webhook/notice. */
export async function grantDraft(tx: Tx, p: PlatformServices, b: BorrowerCtx, d: DraftRow, proof: Pick<StepUpProof, 'id' | 'actionHashHex' | 'otpChannel'>,
  o: { notify: boolean } = { notify: true }): Promise<{ consentId: ConsentId; receiptCode: string }> {
  if (d.draft_hash.toString('hex') !== proof.actionHashHex) throw new AppError('consent.draft_changed', 403, 'err.consent.draft_changed');
  const now = p.clock.now();
  const grantee = p.reference.grantee(d.lender_id);
  const consentId = p.ids.uuid() as ConsentId;
  const rec = grantRecord({ recordId: p.ids.uuid(), consentId, borrowerId: b.borrowerId, lender: { id: grantee.lenderId, code: grantee.code, displayName: grantee.displayName },
    params: paramsOf(d), draftHashHex: proof.actionHashHex, expiresAt: new Date(now.getTime() + d.duration_days * 86_400_000), occurredAt: now,
    confirmation: { method: 'pin+otp', step_up_id: proof.id, otp_channel: proof.otpChannel, session_id: b.sessionId,
      device: { id: b.deviceId, first_device: b.device.firstDevice, consent_capable_at: b.device.consentCapableAt.toISOString() },
      ui: { seconds_on_screen: d.rendered_at ? Math.max(0, Math.floor((now.getTime() - d.rendered_at.getTime()) / 1000)) : 0, audio_played: false } } });
  let appended: { seq: number; recordHashHex: string };
  try { appended = await appendRecord(tx, p, 'consent_append_grant', rec); } catch (e) { ledgerError(e); }
  const receiptCode = await issueReceipt(tx, p, { consentId, seq: appended.seq, recordHashHex: appended.recordHashHex, eventType: 'granted', borrowerId: b.borrowerId });
  await tx.execute(sql`UPDATE consent_drafts SET status = 'granted' WHERE id = ${d.id}`);
  await afterLedger(tx, p, rec, receiptCode, o);
  return { consentId, receiptCode };
}
