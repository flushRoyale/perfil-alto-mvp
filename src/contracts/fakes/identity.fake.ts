// Fake IdentityService (owner onboarding, §20.4, §12): persona identities from PERSONAS (kycScenario 'pass' and past
// the capture steps ⇒ verified; low_confidence / duplicate_ci ⇒ review with an open review item; Elena / Tomás still
// capturing ⇒ not_started / pending). Roles as documented: decryption by app_borrower, app_lender, app_staff, app_system.
import { PERSONAS, type BorrowerPersonaKey } from '../personas.ts';
import type { BorrowerId, IdentityCheckId, IsoDate } from '../primitives.ts';
import type { HolderSummary, IdentityService, IdentityStatusView, VerifiedIdentity } from '../services.ts';
import type { KycStatus } from '../vocab.ts';
import { laPazDateOf, type FakeKernel } from './kernel.ts';

const READ = ['app_borrower', 'app_lender', 'app_staff', 'app_system'] as const;
const SNAPSHOT = ['app_borrower', 'app_system'] as const;

const STATUS: Readonly<Record<BorrowerPersonaKey, KycStatus>> = {
  juana: 'verified', rosa: 'verified', mario: 'verified', pedro: 'verified', luis: 'review', carmen: 'review', elena: 'not_started', tomas: 'pending',
};
const DOB: Readonly<Record<BorrowerPersonaKey, string>> = {
  juana: '1984-03-12', rosa: '1990-07-25', mario: '1979-11-02', pedro: '1987-01-30', luis: '1993-05-17', carmen: '1988-09-09', elena: '1995-12-01', tomas: '1991-04-21',
};

export interface FakeIdentityState {
  verifiedAt: Date;
  byBorrower: Map<string, { key: BorrowerPersonaKey; status: KycStatus; openReview: boolean; checkId: IdentityCheckId }>;
}

export const initials = (fullName: string): string => fullName.split(/\s+/).filter(Boolean).map((w) => `${w.slice(0, 1).toUpperCase()}.`).join(' ');

export function createIdentityFake(k: FakeKernel): IdentityService & { readonly state: FakeIdentityState } {
  const state: FakeIdentityState = { verifiedAt: new Date(k.clock.now().getTime() - 30 * 86_400_000), byBorrower: new Map() };
  if (k.seed === 'personas') {
    for (const [key, b] of Object.entries(PERSONAS.borrowers) as [BorrowerPersonaKey, (typeof PERSONAS.borrowers)[BorrowerPersonaKey]][]) {
      const status = STATUS[key];
      state.byBorrower.set(b.id, { key, status, openReview: status === 'review', checkId: k.uuid() as IdentityCheckId });
    }
  }
  const verified = (id: BorrowerId): VerifiedIdentity | null => {
    const s = state.byBorrower.get(id);
    if (!s || s.status !== 'verified') return null;
    const p = PERSONAS.borrowers[s.key];
    return { fullName: p.fullName, ci: { number: p.ci, complement: null, expedition: p.exp }, dob: DOB[s.key] as IsoDate, nit: null,
      verifiedAt: state.verifiedAt, identityCheckId: s.checkId, tier: 'verified', source: 'kyc_vendor' };
  };
  return {
    state,
    async getStatus(tx, borrowerId): Promise<IdentityStatusView> {
      k.enter('identity', 'getStatus', [borrowerId], tx, READ);
      const s = state.byBorrower.get(borrowerId);
      if (!s) return { kycStatus: 'not_started', verifiedAt: null, isAdult: null, openReview: false };
      return { kycStatus: s.status, verifiedAt: s.status === 'verified' ? state.verifiedAt : null, isAdult: s.status === 'verified' ? true : null, openReview: s.openReview };
    },
    async getVerifiedIdentity(tx, borrowerId) {
      k.enter('identity', 'getVerifiedIdentity', [borrowerId], tx, READ);
      const v = verified(borrowerId);
      return v && tx.role === 'app_lender' ? { ...v, nit: null } : v;
    },
    async getHolderSummary(tx, borrowerId): Promise<HolderSummary | null> {
      k.enter('identity', 'getHolderSummary', [borrowerId], tx, SNAPSHOT);
      const v = verified(borrowerId);
      if (!v) return null;
      const last3 = v.ci.number.slice(-3);
      return { fullName: v.fullName, initials: initials(v.fullName), ciMasked: `****${last3} ${v.ci.expedition}`, ciLast3: last3,
        verifiedAt: laPazDateOf(v.verifiedAt) as IsoDate };
    },
  };
}
