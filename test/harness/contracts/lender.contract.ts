// LenderService contract (§20.4, §9, §10.13.1): the borrower's applications and Mario's referral context.
import { beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../../src/contracts/personas.ts';
import type { BorrowerId, Uuid } from '../../../src/contracts/primitives.ts';
import type { LenderService } from '../../../src/contracts/services.ts';
import type { ContractEnv, MakeContractEnv } from './env.ts';

export function runContract(make: MakeContractEnv<LenderService>): void {
  describe('LenderService contract', () => {
    let env: ContractEnv<LenderService>;
    beforeAll(async () => { env = await make(); });

    it('listMyApplications (app_borrower): Juana has PA-2026-000123 open; Mario a rejected one', async () => {
      const j = await env.tx('app_borrower', (tx) => env.service.listMyApplications(tx, PERSONAS.borrowers.juana.id as BorrowerId), { borrower: 'juana' });
      expect(j).toContainEqual(expect.objectContaining({ applicationRef: 'PA-2026-000123', lenderDisplayName: 'Banco A', status: 'open', decidedAt: null }));
      const m = await env.tx('app_borrower', (tx) => env.service.listMyApplications(tx, PERSONAS.borrowers.mario.id as BorrowerId), { borrower: 'mario' });
      const rejected = m.find((a) => a.status === 'rejected');
      expect(rejected?.decidedAt).toBeInstanceOf(Date);
      await expect(env.tx('app_system', (tx) => env.service.listMyApplications(tx, PERSONAS.borrowers.juana.id as BorrowerId))).rejects.toThrow();
    });

    it('getReferralContext (app_system): REJ_CAPACITY from Banco A; unknown → null', async () => {
      const r = await env.tx('app_system', (tx) => env.service.getReferralContext(tx, env.refs.referralId('mario')));
      expect(r).toMatchObject({ lenderId: PERSONAS.orgs.bancoa.id, lenderDisplayName: 'Banco A', reasonCodes: ['REJ_CAPACITY'] });
      expect(r?.decidedAt).toBeInstanceOf(Date);
      expect(await env.tx('app_system', (tx) => env.service.getReferralContext(tx, '0192ffff-0000-7000-8000-000000000003' as Uuid))).toBeNull();
      await expect(env.tx('app_borrower', (tx) => env.service.getReferralContext(tx, env.refs.referralId('mario')), { borrower: 'mario' })).rejects.toThrow();
    });
  });
}
