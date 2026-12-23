// CeilingService contract (§20.4, §14): the §14.10 results (Juana Bs 940 → Bs 10 200 in 12 months at 18 %, Rosa
// Bs 470, Mario Bs 0 with SIN_MARGEN), the pure amounts() of §14.4 step 11, custom terms, and ensureCurrent idempotency.
import { beforeAll, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../../src/contracts/personas.ts';
import type { BorrowerId } from '../../../src/contracts/primitives.ts';
import type { CeilingService } from '../../../src/contracts/services.ts';
import type { ContractEnv, MakeContractEnv } from './env.ts';

const id = (k: keyof typeof PERSONAS.borrowers): BorrowerId => PERSONAS.borrowers[k].id as BorrowerId;

export function runContract(make: MakeContractEnv<CeilingService>): void {
  describe('CeilingService contract', () => {
    let env: ContractEnv<CeilingService>;
    beforeAll(async () => { env = await make(); });

    it('amounts(): §14.4 step 11, floored to Bs 100 (Juana: 5 300 / 10 200 / 14 700 / 18 800)', () => {
      const a = env.service.amounts(94_000, [6, 12, 18, 24], 180_000);
      expect(a).toEqual([
        { termMonths: 6, annualRate: '0.18', maxAmountCentavos: 530_000 }, { termMonths: 12, annualRate: '0.18', maxAmountCentavos: 1_020_000 },
        { termMonths: 18, annualRate: '0.18', maxAmountCentavos: 1_470_000 }, { termMonths: 24, annualRate: '0.18', maxAmountCentavos: 1_880_000 },
      ]);
      expect(env.service.amounts(47_000, [12], 180_000)[0]?.maxAmountCentavos).toBe(510_000);
      expect(env.service.amounts(0, [12], 180_000)[0]?.maxAmountCentavos).toBe(0);
    });

    it('read: Juana Bs 940 with the stored amounts, the reasons and the not-a-score notice', async () => {
      const v = await env.tx('app_system', (tx) => env.service.read(tx, id('juana')));
      expect(v).toMatchObject({ maxInstallmentCentavos: 94_000, modelVersion: 'ceiling-v0.1.0', paramsVersion: 'bo-b-2026-10-01',
        noticeEs: 'Esto no es un puntaje. La decisión es de la entidad.' });
      expect(v?.amounts.find((x) => x.termMonths === 12)).toEqual({ termMonths: 12, annualRate: '0.18', maxAmountCentavos: 1_020_000 });
      expect(v?.reasons.map((r) => r.code)).toEqual(expect.arrayContaining(['ESCENARIO_DE_CRISIS', 'MESES_BLOQUEO_EXCLUIDOS', 'COSTOS_NEGOCIO_TIPICOS', 'AHORROS_AYUDAN']));
      for (const r of v?.reasons ?? []) expect(r.textEs.length).toBeGreaterThan(10);
      expect(v?.inputsHashHex).toMatch(/^[0-9a-f]{64}$/);
      const own = await env.tx('app_borrower', (tx) => env.service.read(tx, id('juana')), { borrower: 'juana' });
      expect(own?.maxInstallmentCentavos).toBe(94_000);
    });

    it('read: Rosa Bs 470; Mario Bs 0 with SIN_MARGEN', async () => {
      expect((await env.tx('app_system', (tx) => env.service.read(tx, id('rosa'))))?.maxInstallmentCentavos).toBe(47_000);
      const m = await env.tx('app_system', (tx) => env.service.read(tx, id('mario')));
      expect(m?.maxInstallmentCentavos).toBe(0);
      expect(m?.reasons.map((r) => r.code)).toContain('SIN_MARGEN');
    });

    it('read with a custom term and rate computes the amount on the fly', async () => {
      const v = await env.tx('app_system', (tx) => env.service.read(tx, id('juana'), { termMonths: 12, annualRatePpm: 240_000 }));
      const a = v?.amounts.find((x) => x.termMonths === 12);
      expect(a?.annualRate).toBe('0.24');
      expect(a?.maxAmountCentavos).toBe(env.service.amounts(94_000, [12], 240_000)[0]?.maxAmountCentavos);
      await expect(env.tx('app_public', (tx) => env.service.read(tx, id('juana')))).rejects.toThrow();
    });

    it('ensureCurrent is idempotent for unchanged inputs', async () => {
      const a = await env.service.ensureCurrent(id('juana'), 'borrower_view');
      const b = await env.service.ensureCurrent(id('juana'), 'borrower_view');
      expect(b).toEqual({ ceilingResultId: a.ceilingResultId, recomputed: false });
    });
  });
}
