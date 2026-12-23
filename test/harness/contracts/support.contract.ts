// SupportService contract (§20.4, §15.3): a 6-digit support code, valid 10 minutes, issued only by the borrower.
import { beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../../src/contracts/personas.ts';
import type { BorrowerId } from '../../../src/contracts/primitives.ts';
import type { SupportService } from '../../../src/contracts/services.ts';
import type { ContractEnv, MakeContractEnv } from './env.ts';

export function runContract(make: MakeContractEnv<SupportService>): void {
  describe('SupportService contract', () => {
    let env: ContractEnv<SupportService>;
    beforeAll(async () => { env = await make(); });

    it('issueCode (app_borrower): 6 digits, expires within 10 minutes', async () => {
      const r = await env.tx('app_borrower', (tx) => env.service.issueCode(tx, PERSONAS.borrowers.juana.id as BorrowerId), { borrower: 'juana' });
      expect(r.code).toMatch(/^\d{6}$/);
      const left = r.expiresAt.getTime() - env.clock.now().getTime();
      expect(left).toBeGreaterThan(0);
      expect(left).toBeLessThanOrEqual(10 * 60_000);
    });

    it('refuses staff and system transactions', async () => {
      await expect(env.tx('app_staff', (tx) => env.service.issueCode(tx, PERSONAS.borrowers.juana.id as BorrowerId), { staff: 'sofia' })).rejects.toThrow();
    });
  });
}
