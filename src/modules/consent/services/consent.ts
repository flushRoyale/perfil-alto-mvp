// ConsentService (§20.4) for the MVP: effective consents (read every time, no cache), the borrower's list, children,
// the system-side revocations (account deletion, "Pausar todo") and the consent hold. Assisted / remote requests
// (createRequest, getRequestStatus, cancelRequest) are designed (§7.16) but not built: they throw ConsentRequestsPostponed.
import type { ModuleContext } from '../../../contracts/module.ts';
import type { Tx } from '../../../contracts/platform.ts';
import type { BorrowerId, ConsentId, LenderId } from '../../../contracts/primitives.ts';
import type { ConsentService, ConsentSummary, EffectiveConsent } from '../../../contracts/services.ts';
import type { ConsentDirection, ConsentEndReason, ConsentStatus, PurposeCode, ScopeToken } from '../../../contracts/vocab.ts';
import { sql } from '../../../platform/db/sql.ts';
import { afterLedger, appendRecord, endRecord, grantedRecordOf, issueReceipt } from '../ledger.ts';

export class ConsentRequestsPostponed extends Error {
  constructor() { super('assisted and remote consent requests are not built in this MVP (DESIGN §27.2)'); this.name = 'ConsentRequestsPostponed'; }
}

interface StateRow {
  consent_id: ConsentId; borrower_id: BorrowerId; lender_id: LenderId; direction: ConsentDirection; purpose_code: PurposeCode; application_ref: string | null;
  scope_tokens: ScopeToken[]; status: ConsentStatus; granted_at: Date; expires_at: Date; ended_at: Date | null; parent_consent_id: ConsentId | null;
}

export function createConsentService(ctx: ModuleContext): ConsentService {
  const p = ctx.platform;

  /** app_system: ends every active outbound consent of a borrower with a system revoke record. */
  async function revokeAll(tx: Tx, borrowerId: BorrowerId, reason: Extract<ConsentEndReason, 'account_deletion' | 'device_compromise'>): Promise<number> {
    const rows = await tx.query<{ consent_id: ConsentId }>(sql`SELECT consent_id FROM consent_state WHERE borrower_id = ${borrowerId} AND direction = 'outbound'
      AND status = 'active' AND parent_consent_id IS NULL ORDER BY granted_at`);
    for (const r of rows) {
      const granted = await grantedRecordOf(tx, r.consent_id);
      if (!granted) continue;
      const rec = endRecord(granted, { recordId: p.ids.uuid(), eventType: 'revoked', reason, actor: { type: 'system', id: null },
        confirmation: { method: 'system' }, occurredAt: p.clock.now() });
      const { seq, recordHashHex } = await appendRecord(tx, p, 'consent_append_system', rec);
      const code = await issueReceipt(tx, p, { consentId: r.consent_id, seq, recordHashHex, eventType: 'revoked', borrowerId });
      await afterLedger(tx, p, rec, code, { notify: false });
    }
    return rows.length;
  }

  return {
    async getEffective(tx, consentId): Promise<EffectiveConsent | null> {
      const r = await tx.maybeOne<StateRow>(sql`SELECT consent_id, borrower_id, lender_id, direction, purpose_code, application_ref, scope_tokens, status,
          granted_at, expires_at, ended_at, parent_consent_id
        FROM consent_state WHERE consent_id = ${consentId} AND status = 'active' AND expires_at > app_now()`);
      return r ? { consentId: r.consent_id, borrowerId: r.borrower_id, lenderId: r.lender_id, direction: r.direction, purpose: r.purpose_code,
        applicationRef: r.application_ref, scopes: r.scope_tokens, grantedAt: r.granted_at, expiresAt: r.expires_at, parentConsentId: r.parent_consent_id } : null;
    },

    async listForBorrower(tx, borrowerId): Promise<readonly ConsentSummary[]> {
      const rows = await tx.query<StateRow>(sql`SELECT consent_id, borrower_id, lender_id, direction, purpose_code, application_ref, scope_tokens, status,
          granted_at, expires_at, ended_at, parent_consent_id
        FROM consent_state WHERE borrower_id = ${borrowerId} ORDER BY granted_at DESC`);
      const parents = rows.filter((r) => !r.parent_consent_id);
      return parents.map((r) => ({
        consentId: r.consent_id, lenderDisplayName: p.reference.grantee(r.lender_id).displayName, purpose: r.purpose_code,
        status: r.status === 'active' && r.expires_at <= p.clock.now() ? 'expired' : r.status,
        grantedAt: r.granted_at, expiresAt: r.expires_at, endedAt: r.ended_at, scopes: r.scope_tokens,
        children: rows.filter((c) => c.parent_consent_id === r.consent_id).map((c) => ({ consentId: c.consent_id, purpose: c.purpose_code, status: c.status })),
      }));
    },

    async hasEffectiveChild(tx, parentConsentId, purpose) {
      const r = await tx.maybeOne<{ consent_id: ConsentId }>(sql`SELECT consent_id FROM consent_state WHERE parent_consent_id = ${parentConsentId}
        AND purpose_code = ${purpose} AND status = 'active' AND expires_at > app_now() LIMIT 1`);
      return r?.consent_id ?? null;
    },

    async createRequest() { throw new ConsentRequestsPostponed(); },
    async getRequestStatus() { throw new ConsentRequestsPostponed(); },
    async cancelRequest() { throw new ConsentRequestsPostponed(); },

    revokeAllForDeletion: (tx, borrowerId) => revokeAll(tx, borrowerId, 'account_deletion'),
    pauseAll: (tx, borrowerId) => revokeAll(tx, borrowerId, 'device_compromise'),

    async applyConsentBlock(tx, borrowerId, input) {
      await tx.execute(sql`UPDATE borrowers SET consent_hold_until = GREATEST(COALESCE(consent_hold_until, ${input.until}), ${input.until}), updated_at = ${p.clock.now()}
        WHERE id = ${borrowerId}`);
    },
  };
}
