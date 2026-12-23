// The memo's evidence page (DESIGN §27.4): the consent record this assessment relies on (ledger seq, record hash,
// signed receipt) and this lender's access events under that consent (the same lines the borrower sees). The lender
// role cannot read audit_events or the ledger hashes (§4.6), so this runs in ONE allowlisted app_system transaction
// (`lender.memo_access_log`), scoped to the consent + borrower + lender the caller was just authorized for by
// withApplicationConsent. It must run after that transaction ends (no nested transactions on one plane).
import type { PlatformServices } from '../../../contracts/platform.ts';
import type { BorrowerId, ConsentId, LenderId } from '../../../contracts/primitives.ts';
import { sql } from '../../../platform/db/sql.ts';

export interface MemoEvidence {
  consent: { seq: number; recordHashHex: string; occurredAt: Date; expiresAt: Date | null; scopes: string[]; purposeText: string; applicationRef: string | null;
    textVersion: string; method: string | null; receiptCode: string | null; receiptKeyId: string | null };
  accesses: { seq: number; at: Date; actor: string; action: string; scopes: string[]; recordHashHex: string }[];
  chain: { lastSeq: number };
}

export async function readEvidence(p: PlatformServices, ids: { consentId: ConsentId; borrowerId: BorrowerId; lenderId: LenderId }): Promise<MemoEvidence | null> {
  return p.system('lender.memo_access_log', async (tx) => {
    const g = await tx.maybeOne<{ seq: number; record_hash: Buffer; occurred_at: Date; expires_at: Date | null; scope_tokens: string[]; purpose_text_es: string;
      application_ref: string | null; text_version: string; method: string | null }>(sql`SELECT seq, record_hash, occurred_at, expires_at, scope_tokens, purpose_text_es,
        application_ref, text_version, confirmation->>'method' AS method
      FROM consent_ledger WHERE consent_id = ${ids.consentId} AND borrower_id = ${ids.borrowerId} AND lender_id = ${ids.lenderId} AND event_type = 'granted'`);
    if (!g) return null;
    const r = await tx.maybeOne<{ receipt_code: string; key_id: string }>(sql`SELECT receipt_code, key_id FROM consent_receipts WHERE ledger_seq = ${g.seq}`);
    const rows = await tx.query<{ seq: number; occurred_at: Date; actor_label: string | null; action: string; data_scopes: string[]; record_hash: Buffer }>(sql`
      SELECT seq, occurred_at, actor_label, action, data_scopes, record_hash FROM audit_events
      WHERE consent_id = ${ids.consentId} AND subject_borrower_id = ${ids.borrowerId} AND actor_org_id = ${ids.lenderId}
        AND category = 'data_access' ORDER BY seq`);
    const head = await tx.one<{ last: number }>(sql`SELECT coalesce(max(seq), 0)::int AS last FROM audit_events`);
    return {
      consent: { seq: Number(g.seq), recordHashHex: g.record_hash.toString('hex'), occurredAt: g.occurred_at, expiresAt: g.expires_at, scopes: g.scope_tokens,
        purposeText: g.purpose_text_es, applicationRef: g.application_ref, textVersion: g.text_version, method: g.method, receiptCode: r?.receipt_code ?? null,
        receiptKeyId: r?.key_id ?? null },
      accesses: rows.map((x) => ({ seq: Number(x.seq), at: x.occurred_at, actor: x.actor_label ?? 'Banco A', action: x.action, scopes: x.data_scopes,
        recordHashHex: x.record_hash.toString('hex') })),
      chain: { lastSeq: head.last },
    };
  });
}
