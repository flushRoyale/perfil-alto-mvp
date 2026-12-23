// IdentityService (§20.4, §12): KYC status and the verified identity of a borrower. Values are decrypted under the
// caller's role (E5): app_borrower (own), app_lender (an effective consent covering identity:verified and an access
// event of this transaction), app_staff (stf), app_system. A lender transaction without an access event records one
// first (action identity.lender_read), so the RLS predicate @lend(...) can open.
import type { ModuleContext } from '../../../contracts/module.ts';
import type { Tx } from '../../../contracts/platform.ts';
import type { BorrowerId, ConsentId, IdentityCheckId, IsoDate } from '../../../contracts/primitives.ts';
import type { HolderSummary, IdentityService, IdentityStatusView, VerifiedIdentity } from '../../../contracts/services.ts';
import type { KycStatus } from '../../../contracts/vocab.ts';
import { laPazDate } from '../../../platform/clock/index.ts';
import { sql } from '../../../platform/db/sql.ts';

export const IDENTITY_LENDER_READ = 'identity.lender_read';

interface IdentityRow {
  full_name_enc: Buffer; ci_enc: Buffer; dob_enc: Buffer | null; is_adult: boolean; identity_check_id: IdentityCheckId; verified_at: Date;
}
export interface CiValue { number: string; complement: string | null; expedition: string }

export const initialsOf = (fullName: string): string => fullName.split(/\s+/).filter(Boolean).map((w) => `${w.slice(0, 1).toUpperCase()}.`).join(' ');

export function createIdentityService(ctx: ModuleContext): IdentityService {
  const { crypto } = ctx.platform;
  const ref = (borrowerId: BorrowerId, column: string) => ({ table: 'borrower_identity', column, rowId: borrowerId, owner: { borrowerId } });

  /** app_lender: make sure this transaction has an access event naming the borrower (RLS @lend needs it). */
  async function ensureLenderAccess(tx: Tx, borrowerId: BorrowerId): Promise<void> {
    const r = await tx.one<{ logged: boolean; lender: string | null; actor: string | null; actor_type: string | null; consent: ConsentId | null }>(sql`
      SELECT access_logged(${borrowerId}) AS logged, app_lender_id()::text AS lender, app_claim('actor_id') AS actor,
        app_claim('actor_type') AS actor_type, app_uuid('consent_id') AS consent`);
    if (r.logged) return;
    if (!r.lender || !r.actor || !r.consent) return;                    // no consent claim: RLS shows nothing anyway
    await ctx.platform.audit.recordDataAccess(tx, {
      action: IDENTITY_LENDER_READ, outcome: 'success',
      actor: { type: r.actor_type === 'api_client' ? 'api_client' : 'lender_user', id: r.actor, orgId: r.lender },
      subjectBorrowerId: borrowerId, consentId: r.consent, purposeCode: 'loan_evaluation', dataScopes: ['identity:verified'],
    });
  }

  async function readVerified(tx: Tx, borrowerId: BorrowerId): Promise<VerifiedIdentity | null> {
    if (tx.role === 'app_lender') await ensureLenderAccess(tx, borrowerId);
    const row = await tx.maybeOne<IdentityRow>(sql`SELECT full_name_enc, ci_enc, dob_enc, is_adult, identity_check_id, verified_at
      FROM borrower_identity WHERE borrower_id = ${borrowerId}`);
    if (!row) return null;
    const fullName = await crypto.open<string>(tx, ref(borrowerId, 'full_name_enc'), row.full_name_enc);
    const ci = await crypto.open<CiValue>(tx, ref(borrowerId, 'ci_enc'), row.ci_enc);
    const dob = row.dob_enc ? await crypto.open<string>(tx, ref(borrowerId, 'dob_enc'), row.dob_enc) : null;
    return { fullName, ci: { number: ci.number, complement: ci.complement ?? null, expedition: ci.expedition }, dob: dob as IsoDate | null,
      nit: null, verifiedAt: row.verified_at, identityCheckId: row.identity_check_id, tier: 'verified', source: 'kyc_vendor' };
  }

  return {
    async getStatus(tx, borrowerId): Promise<IdentityStatusView> {
      const b = await tx.maybeOne<{ kyc_status: KycStatus; kyc_verified_at: Date | null }>(sql`SELECT kyc_status, kyc_verified_at FROM borrowers WHERE id = ${borrowerId}`);
      if (!b) return { kycStatus: 'not_started', verifiedAt: null, isAdult: null, openReview: false };
      const adult = await tx.maybeOne<{ is_adult: boolean }>(sql`SELECT is_adult FROM borrower_identity WHERE borrower_id = ${borrowerId}`);
      let openReview = b.kyc_status === 'review';
      if (tx.role === 'app_system') {
        const r = await tx.maybeOne<{ n: number }>(sql`SELECT count(*)::int AS n FROM review_items WHERE borrower_id = ${borrowerId}
          AND queue IN ('identity', 'duplicate') AND status <> 'resolved'`);
        openReview = (r?.n ?? 0) > 0;
      }
      const verified = b.kyc_status === 'verified';
      return { kycStatus: b.kyc_status, verifiedAt: verified ? b.kyc_verified_at : null, isAdult: verified ? (adult?.is_adult ?? null) : null, openReview };
    },

    getVerifiedIdentity: (tx, borrowerId) => readVerified(tx, borrowerId),

    async getHolderSummary(tx, borrowerId): Promise<HolderSummary | null> {
      const v = await readVerified(tx, borrowerId);
      if (!v) return null;
      const last3 = v.ci.number.slice(-3);
      return { fullName: v.fullName, initials: initialsOf(v.fullName), ciMasked: `****${last3} ${v.ci.expedition}`, ciLast3: last3,
        verifiedAt: laPazDate(v.verifiedAt) as IsoDate };
    },
  };
}
