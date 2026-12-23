// ComplaintService contract (§20.4, §7.17, §10.13.2): "Reportar abuso" creates a tracked complaint with a deadline.
import { beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../../src/contracts/personas.ts';
import type { BorrowerId } from '../../../src/contracts/primitives.ts';
import type { ComplaintService } from '../../../src/contracts/services.ts';
import type { ContractEnv, MakeContractEnv } from './env.ts';

export function runContract(make: MakeContractEnv<ComplaintService>): void {
  describe('ComplaintService contract', () => {
    let env: ContractEnv<ComplaintService>;
    beforeAll(async () => { env = await make(); });

    it('createFromAbuseReport (app_borrower): RC-YYYY-NNNNNN and a response deadline in the future', async () => {
      const r = await env.tx('app_borrower', (tx) => env.service.createFromAbuseReport(tx, {
        borrowerId: PERSONAS.borrowers.juana.id as BorrowerId, consentId: env.refs.consentId('juana'), requestId: null,
      }), { borrower: 'juana' });
      expect(r.trackingNo).toMatch(/^RC-\d{4}-\d{6}$/);
      expect(r.complaintId).toMatch(/^[0-9a-f-]{36}$/);
      expect(r.responseDueAt.getTime()).toBeGreaterThan(env.clock.now().getTime());
    });

    it('refuses other roles', async () => {
      await expect(env.tx('app_system', (tx) => env.service.createFromAbuseReport(tx, {
        borrowerId: PERSONAS.borrowers.juana.id as BorrowerId, consentId: env.refs.consentId('juana'), requestId: null,
      }))).rejects.toThrow();
    });
  });
}
