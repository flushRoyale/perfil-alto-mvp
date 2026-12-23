// Fake LenderService (owner lender, §20.4, §9, §10.13.1): Juana's open application PA-2026-000123 and Mario's rejected
// application (REJ_CAPACITY) with a referral to the rebuild track. Roles: getReferralContext app_system;
// listMyApplications app_borrower (view my_applications).
import { PERSONAS } from '../personas.ts';
import type { ApplicationId, LenderId, Uuid } from '../primitives.ts';
import type { LenderService, MyApplicationView, ReferralContext } from '../services.ts';
import { FAKE_IDS, type FakeKernel } from './kernel.ts';

const DAY = 86_400_000;
export const MARIO_APPLICATION_REF = 'PA-2026-000098';

export function createLenderFake(k: FakeKernel): LenderService {
  const apps = new Map<string, MyApplicationView[]>();
  const referrals = new Map<string, ReferralContext>();
  if (k.seed === 'personas') {
    const now = k.clock.now().getTime();
    const bancoa = PERSONAS.orgs.bancoa;
    apps.set(PERSONAS.borrowers.juana.id, [{ applicationRef: PERSONAS.borrowers.juana.applicationRef, lenderDisplayName: bancoa.displayName, status: 'open',
      openedAt: new Date(now - 2 * DAY), decidedAt: null }]);
    apps.set(PERSONAS.borrowers.mario.id, [{ applicationRef: MARIO_APPLICATION_REF, lenderDisplayName: bancoa.displayName, status: 'rejected',
      openedAt: new Date(now - 10 * DAY), decidedAt: new Date(now - 5 * DAY) }]);
    referrals.set(FAKE_IDS.referral.mario, { referralId: FAKE_IDS.referral.mario as Uuid, lenderId: bancoa.id as LenderId, lenderDisplayName: bancoa.displayName,
      applicationId: FAKE_IDS.application.mario as ApplicationId, reasonCodes: ['REJ_CAPACITY'], requestedInstallmentCentavos: 60_000, decidedAt: new Date(now - 5 * DAY) });
  }
  return {
    async getReferralContext(tx, referralId) {
      k.enter('lender', 'getReferralContext', [referralId], tx, ['app_system']);
      const r = referrals.get(referralId);
      return r ? { ...r, reasonCodes: [...r.reasonCodes] } : null;
    },
    async listMyApplications(tx, borrowerId) {
      k.enter('lender', 'listMyApplications', [borrowerId], tx, ['app_borrower']);
      return (apps.get(borrowerId) ?? []).map((a) => ({ ...a }));
    },
  };
}
