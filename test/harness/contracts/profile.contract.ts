// ProfileService contract (§20.4, §11.9, §14.7, §16.6): Juana's income summary (typical Bs 13 400, May-June excluded),
// ceiling inputs, completeness, and the tier downgrade / lift cycle.
import { beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../../src/contracts/personas.ts';
import type { BorrowerId, Uuid } from '../../../src/contracts/primitives.ts';
import type { ProfileService } from '../../../src/contracts/services.ts';
import type { ContractEnv, MakeContractEnv } from './env.ts';

const J = PERSONAS.borrowers.juana.id as BorrowerId;
const R = PERSONAS.borrowers.rosa.id as BorrowerId;

export function runContract(make: MakeContractEnv<ProfileService>): void {
  describe('ProfileService contract', () => {
    let env: ContractEnv<ProfileService>;
    beforeAll(async () => { env = await make(); });

    it('getIncomeSummary: Juana verified, median Bs 13 400 over 6 months, the blockade months excluded', async () => {
      const s = await env.tx('app_system', (tx) => env.service.getIncomeSummary(tx, J));
      expect(s).toMatchObject({ algoVersion: 'income-summary-v1', medianCentavos: 1_340_000, monthsUsed: 6, tierMix: 'verified', variationEs: 'poco' });
      expect(s?.excludedShockMonths).toEqual(['2026-05', '2026-06']);
      expect(s?.best).toEqual({ month: '2026-09', centavos: 1_440_000 });
      expect(s?.worst).toEqual({ month: '2026-02', centavos: 1_260_000 });
      expect(s?.cv).toMatch(/^\d+\.\d{3}$/);
      expect(s?.inputsHashHex).toMatch(/^[0-9a-f]{64}$/);
      for (const m of s?.months ?? []) expect(Number.isSafeInteger(m.centavos)).toBe(true);
      const own = await env.tx('app_borrower', (tx) => env.service.getIncomeSummary(tx, J), { borrower: 'juana' });
      expect(own?.medianCentavos).toBe(1_340_000);
    });

    it('getIncomeSummary: Rosa\'s statements count as "Declarado, con documento"', async () => {
      const s = await env.tx('app_system', (tx) => env.service.getIncomeSummary(tx, R));
      expect(s?.tierMix).toBe('self_reported_doc');
      for (const m of s?.months ?? []) expect(m).toMatchObject({ tier: 'self_reported', evidence: 'document_attached' });
    });

    it('getCeilingInputs (app_system): business, obligations, savings and flags as §14.7', async () => {
      const i = await env.tx('app_system', (tx) => env.service.getCeilingInputs(tx, J));
      expect(i.business.type).toBe('comida_preparada');
      expect(i.business.costs?.centavos).toBe(600_000);
      expect(i.obligations.map((o) => o.kind).sort()).toEqual(['pasanaku', 'supplier_credit']);
      expect(i.obligations.reduce((a, o) => a + o.monthlyEquivCentavos, 0)).toBe(73_333);
      expect(i.savings).toEqual([expect.objectContaining({ centavos: 150_000, tier: 'self_reported' })]);
      expect(i.flags).toEqual({ dataQualityFlag: 'none', itemsInReview: 0 });
      expect(i.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      await expect(env.tx('app_borrower', (tx) => env.service.getCeilingInputs(tx, J), { borrower: 'juana' })).rejects.toThrow();
    });

    it('getCompleteness (app_borrower): a percentage and the missing sections', async () => {
      const c = await env.tx('app_borrower', (tx) => env.service.getCompleteness(tx, J), { borrower: 'juana' });
      expect(c.percent).toBeGreaterThanOrEqual(0);
      expect(c.percent).toBeLessThanOrEqual(100);
      expect(c.missing).toEqual([]);
      expect(c.verified + c.selfReported).toBeGreaterThan(0);
    });

    it('applyTierDowngrade marks the data-quality flag; liftTierDowngrade clears it (§16.6)', async () => {
      const until = new Date(env.clock.now().getTime() + 90 * 86_400_000);
      await env.tx('app_system', (tx) => env.service.applyTierDowngrade(tx, R, { flagId: '0192f1aa-0000-7000-8000-000000000001' as Uuid, until }));
      expect((await env.tx('app_system', (tx) => env.service.getCeilingInputs(tx, R))).flags.dataQualityFlag).toBe('false_information_confirmed');
      await env.tx('app_system', (tx) => env.service.liftTierDowngrade(tx, R, { reason: 'appeal_upheld' }));
      expect((await env.tx('app_system', (tx) => env.service.getCeilingInputs(tx, R))).flags.dataQualityFlag).toBe('none');
    });
  });
}
