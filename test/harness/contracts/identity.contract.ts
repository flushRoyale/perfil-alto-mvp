// IdentityService contract (§20.4, §12, §13.2): persona-seeded expectations every implementation must meet.
import { beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../../src/contracts/personas.ts';
import type { BorrowerId } from '../../../src/contracts/primitives.ts';
import type { IdentityService } from '../../../src/contracts/services.ts';
import type { ContractEnv, MakeContractEnv } from './env.ts';

const id = (k: keyof typeof PERSONAS.borrowers): BorrowerId => PERSONAS.borrowers[k].id as BorrowerId;

export function runContract(make: MakeContractEnv<IdentityService>): void {
  describe('IdentityService contract', () => {
    let env: ContractEnv<IdentityService>;
    beforeAll(async () => { env = await make(); });

    it('getStatus: Juana verified (adult, no open review); Luis in review with an open item', async () => {
      const j = await env.tx('app_system', (tx) => env.service.getStatus(tx, id('juana')));
      expect(j).toMatchObject({ kycStatus: 'verified', isAdult: true, openReview: false });
      expect(j.verifiedAt).toBeInstanceOf(Date);
      const l = await env.tx('app_system', (tx) => env.service.getStatus(tx, id('luis')));
      expect(l).toMatchObject({ kycStatus: 'review', openReview: true, verifiedAt: null });
    });

    it('getVerifiedIdentity: the verified persona identity; null while not verified', async () => {
      const v = await env.tx('app_system', (tx) => env.service.getVerifiedIdentity(tx, id('juana')));
      expect(v).toMatchObject({ fullName: 'Juana Mamani Quispe', ci: { number: '9990012', expedition: 'LP' }, tier: 'verified', source: 'kyc_vendor' });
      expect(v?.verifiedAt).toBeInstanceOf(Date);
      expect(await env.tx('app_system', (tx) => env.service.getVerifiedIdentity(tx, id('luis')))).toBeNull();
      const own = await env.tx('app_borrower', (tx) => env.service.getVerifiedIdentity(tx, id('juana')), { borrower: 'juana' });
      expect(own?.fullName).toBe('Juana Mamani Quispe');
    });

    it('getVerifiedIdentity as app_lender never returns the NIT (column not granted, §4.6)', async () => {
      const v = await env.tx('app_lender', (tx) => env.service.getVerifiedIdentity(tx, id('juana')), { lenderUser: 'ana', consentOf: 'juana' });
      expect(v?.nit ?? null).toBeNull();
    });

    it('getHolderSummary: initials and the masked CI for the certificate snapshot (§13.2)', async () => {
      const h = await env.tx('app_system', (tx) => env.service.getHolderSummary(tx, id('juana')));
      expect(h).toMatchObject({ fullName: 'Juana Mamani Quispe', initials: 'J. M. Q.', ciMasked: '****012 LP', ciLast3: '012' });
      expect(h?.verifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(await env.tx('app_system', (tx) => env.service.getHolderSummary(tx, id('carmen')))).toBeNull();
    });

    it('refuses roles that may not read identities (app_public)', async () => {
      await expect(env.tx('app_public', (tx) => env.service.getVerifiedIdentity(tx, id('juana')))).rejects.toThrow();
    });
  });
}
