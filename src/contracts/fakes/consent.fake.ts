// Fake ConsentService (owner consent, §20.4, §7): Juana's active loan_evaluation consent to Banco A for
// PA-2026-000123 (assisted by Ana, 30 days) with a repayment_reporting child; requests with 6-digit codes that expire
// after 15 minutes. State is read on every call (no cache), expiry follows the injected clock. Roles: getEffective by
// any data-plane role but app_public/app_auth; listForBorrower app_borrower; requests app_lender; bulk ends app_system.
import { PERSONAS } from '../personas.ts';
import type { BorrowerId, ConsentId, LenderId, Uuid } from '../primitives.ts';
import type { ConsentService, ConsentSummary, EffectiveConsent } from '../services.ts';
import type { ConsentStatus, OutboundScope, ScopeToken } from '../vocab.ts';
import { FAKE_IDS, FakeNotFoundError, type FakeKernel } from './kernel.ts';

const EFFECTIVE = ['app_borrower', 'app_lender', 'app_staff', 'app_system'] as const;
const CHILD = ['app_borrower', 'app_lender', 'app_system'] as const;
const OWN = ['app_borrower'] as const;
const LENDER = ['app_lender'] as const;
const SYS = ['app_system'] as const;
const DAY = 86_400_000;
export const REQUEST_TTL_MS = 15 * 60_000;

/** Banco A's default request (§7.6): the required items are always on. */
export const BANCOA_REQUIRED: readonly OutboundScope[] = ['identity:verified', 'income:verified', 'obligations:self_reported', 'essentials:self_reported', 'ceiling:derived'];

interface FakeConsent extends EffectiveConsent { status: ConsentStatus; endedAt: Date | null; endReason: string | null }
interface FakeRequest { id: Uuid; lenderId: LenderId; code: string; expiresAt: Date; status: 'pending' | 'claimed' | 'granted' | 'declined' | 'expired' | 'cancelled';
  scopes: readonly OutboundScope[]; applicationRef: string; consentId: ConsentId | null }

export function createConsentFake(k: FakeKernel): ConsentService & { readonly consents: Map<string, FakeConsent>; readonly holds: Map<string, Date> } {
  const consents = new Map<string, FakeConsent>();
  const requests = new Map<string, FakeRequest>();
  const holds = new Map<string, Date>();
  let codeCounter = 0;
  const now = (): Date => k.clock.now();
  if (k.seed === 'personas') {
    const grantedAt = new Date(now().getTime() - 2 * DAY);
    const expiresAt = new Date(grantedAt.getTime() + 30 * DAY);
    const base = { borrowerId: PERSONAS.borrowers.juana.id as BorrowerId, lenderId: PERSONAS.orgs.bancoa.id as LenderId, grantedAt, expiresAt,
      status: 'active' as const, endedAt: null, endReason: null };
    consents.set(FAKE_IDS.consent.juana, { ...base, consentId: FAKE_IDS.consent.juana as ConsentId, direction: 'outbound', purpose: 'loan_evaluation',
      applicationRef: PERSONAS.borrowers.juana.applicationRef, scopes: [...BANCOA_REQUIRED, 'business:self_reported'].sort() as ScopeToken[], parentConsentId: null });
    consents.set(FAKE_IDS.consent.juanaRepayment, { ...base, consentId: FAKE_IDS.consent.juanaRepayment as ConsentId, direction: 'inbound',
      purpose: 'repayment_reporting', applicationRef: PERSONAS.borrowers.juana.applicationRef, scopes: ['repayments:report'], parentConsentId: FAKE_IDS.consent.juana as ConsentId });
  }
  const effective = (c: FakeConsent | undefined): c is FakeConsent => !!c && c.status === 'active' && c.expiresAt.getTime() > now().getTime();
  const view = (c: FakeConsent): EffectiveConsent => ({ consentId: c.consentId, borrowerId: c.borrowerId, lenderId: c.lenderId, direction: c.direction, purpose: c.purpose,
    applicationRef: c.applicationRef, scopes: [...c.scopes], grantedAt: c.grantedAt, expiresAt: c.expiresAt, parentConsentId: c.parentConsentId });
  const statusOf = (c: FakeConsent): ConsentStatus => (c.status === 'active' && c.expiresAt.getTime() <= now().getTime() ? 'expired' : c.status);
  const end = (c: FakeConsent, reason: string): void => { c.status = 'revoked'; c.endedAt = now(); c.endReason = reason; };
  const endAll = (borrowerId: string, reason: string): number => {
    let n = 0;
    for (const c of consents.values()) if (c.borrowerId === borrowerId && effective(c)) { end(c, reason); n++; }
    return n;
  };
  const request = (id: Uuid): FakeRequest => {
    const r = requests.get(id);
    if (!r) throw new FakeNotFoundError(`consent request ${id}`);
    if (r.status === 'pending' && r.expiresAt.getTime() <= now().getTime()) r.status = 'expired';
    return r;
  };
  return {
    consents, holds,
    async getEffective(tx, consentId) {
      k.enter('consent', 'getEffective', [consentId], tx, EFFECTIVE);
      const c = consents.get(consentId);
      return effective(c) ? view(c) : null;
    },
    async listForBorrower(tx, borrowerId): Promise<readonly ConsentSummary[]> {
      k.enter('consent', 'listForBorrower', [borrowerId], tx, OWN);
      const mine = [...consents.values()].filter((c) => c.borrowerId === borrowerId);
      return mine.filter((c) => c.parentConsentId === null).map((c) => ({
        consentId: c.consentId, lenderDisplayName: PERSONAS.orgs.bancoa.displayName, purpose: c.purpose, status: statusOf(c),
        grantedAt: c.grantedAt, expiresAt: c.expiresAt, endedAt: c.endedAt, scopes: [...c.scopes],
        children: mine.filter((x) => x.parentConsentId === c.consentId).map((x) => ({ consentId: x.consentId, purpose: x.purpose, status: statusOf(x) })),
      }));
    },
    async hasEffectiveChild(tx, parentConsentId, purpose) {
      k.enter('consent', 'hasEffectiveChild', [parentConsentId, purpose], tx, CHILD);
      const c = [...consents.values()].find((x) => x.parentConsentId === parentConsentId && x.purpose === purpose && effective(x));
      return c ? c.consentId : null;
    },
    async createRequest(tx, by, input) {
      k.enter('consent', 'createRequest', [by.orgUserId, input], tx, LENDER);
      const id = k.uuid();
      codeCounter += 1;
      const code = String((codeCounter * 7_919 + 104_729) % 1_000_000).padStart(6, '0');
      const scopes = [...new Set([...BANCOA_REQUIRED, ...input.items.filter((i) => i.selected).map((i) => i.scope)])].sort() as OutboundScope[];
      const expiresAt = new Date(now().getTime() + REQUEST_TTL_MS);
      requests.set(id, { id, lenderId: by.orgId as LenderId, code, expiresAt, status: 'pending', scopes, applicationRef: input.applicationRef, consentId: null });
      return { requestId: id, code, qrUrl: `https://perfilalto.example/s/solicitud/${id}`, expiresAt };
    },
    async getRequestStatus(tx, requestId) {
      k.enter('consent', 'getRequestStatus', [requestId], tx, LENDER);
      const r = request(requestId);
      return { status: r.status, claimerHint: null, consentId: r.consentId };
    },
    async cancelRequest(tx, requestId) {
      k.enter('consent', 'cancelRequest', [requestId], tx, LENDER);
      const r = request(requestId);
      if (r.status === 'pending' || r.status === 'claimed') r.status = 'cancelled';
    },
    async revokeAllForDeletion(tx, borrowerId) {
      k.enter('consent', 'revokeAllForDeletion', [borrowerId], tx, SYS);
      return endAll(borrowerId, 'account_deletion');
    },
    async pauseAll(tx, borrowerId) {
      k.enter('consent', 'pauseAll', [borrowerId], tx, SYS);
      return endAll(borrowerId, 'device_compromise');
    },
    async applyConsentBlock(tx, borrowerId, input) {
      k.enter('consent', 'applyConsentBlock', [borrowerId, input], tx, SYS);
      holds.set(borrowerId, input.until);
    },
  };
}
