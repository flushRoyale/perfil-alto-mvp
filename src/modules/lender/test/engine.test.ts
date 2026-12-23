// Underwriting engine golden vectors (DESIGN §27.3), worked by hand from the persona data:
// Juana approves (DSCR 1.981, stressed 1.250), asking Bs 20 000 she gets a reduced offer of Bs 14 500 (the stress test
// binds), Mario is declined for capacity (household costs exceed what the business leaves), Pedro needs information.
import { describe, expect, it } from 'vitest';
import type { YearMonth } from '../../../contracts/primitives.ts';
import { analyze, annuityAmount, annuityInstallment, cvMilli, type UwInput } from '../underwriting/engine.ts';
import { DEFAULT_POLICY, DEFAULT_TERMS, policyFrom } from '../underwriting/policy.ts';

const LOOKBACK = ['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'];
const months = (bs: readonly number[]) => bs.map((v, i) => ({ month: LOOKBACK[i] as YearMonth, salesCentavos: v * 100, tier: 'verified' as const,
  shock: LOOKBACK[i] === '2026-05' || LOOKBACK[i] === '2026-06' }));
const noHistory = { loans: 0, reports: 0, onTime: 0, late: 0, missed: 0, maxDaysLate: 0, lastPeriod: null };

const juana: UwInput = {
  identity: { fullName: 'Juana Mamani Quispe', ci: '9990012 LP', verifiedAt: '2026-11-23T00:00:00.000Z' },
  business: { type: 'comida_preparada', yearsOperating: 8, gremio: 'Gremio Demo Feria 16 de Julio', declaredCostsCentavos: 600_000,
    assets: [{ kind: 'equipment', description: 'Cocina industrial', valueCentavos: 900_000, acquiredYear: 2021 }, { kind: 'inventory', description: 'Insumos', valueCentavos: 350_000, acquiredYear: null }] },
  months: months([12_900, 13_300, 14_100, 12_800, 12_600, 13_200, 13_900, 6_300, 6_805, 13_100, 13_600, 14_400]),
  household: { size: 4, housingMode: 'own', amounts: { rent: 0, food: 140_000, school: 60_000, transport: 25_000, utilities: 16_000, health: 35_000 },
    floors: { food: 100_000, transport: 15_000, utilities: 12_000 } },
  debts: [
    { kind: 'pasanaku', formality: 'informal', monthlyCentavos: 43_333, tier: 'self_reported', details: { group_size: 10, contribution_centavos: 10_000, turn_received: false, rounds_left: 6 } },
    { kind: 'supplier_credit', formality: 'informal', monthlyCentavos: 30_000, tier: 'self_reported', details: { balance_centavos: 240_000, payment_centavos: 30_000 } },
  ],
  history: { loans: 1, reports: 12, onTime: 12, late: 0, missed: 0, maxDaysLate: 0, lastPeriod: '2025-12' as YearMonth },
  terms: DEFAULT_TERMS, policy: DEFAULT_POLICY,
};

describe('financial math', () => {
  it('annuity installment and its inverse', () => {
    expect(annuityInstallment(1_000_000, 180_000, 12)).toBe(91_680);
    expect(annuityInstallment(1_200_000, 0, 12)).toBe(100_000);
    expect(annuityAmount(91_680, 180_000, 12)).toBe(1_000_000);         // floored to Bs 100
    expect(annuityAmount(0, 180_000, 12)).toBe(0);
  });
  it('CV in milli', () => {
    expect(cvMilli([1_440_000, 1_360_000, 1_310_000, 1_390_000, 1_320_000, 1_260_000])).toBe(47);
    expect(cvMilli([5])).toBe(0);
  });
});

describe('Juana (approve)', () => {
  const a = analyze(juana);
  it('normal month, typical cost ratio (higher than declared), net business income and free cash', () => {
    expect(a.normal).toMatchObject({ salesCentavos: 1_340_000, costBasis: 'typical', costRatioBps: 5500, costsCentavos: 737_000, netBusinessCentavos: 603_000,
      householdCentavos: 276_000, debtServiceCentavos: 73_333, freeCashCentavos: 253_667 });
    expect(a.normal.months).toEqual(['2026-02', '2026-03', '2026-04', '2026-07', '2026-08', '2026-09']);
    expect(a.statements).toHaveLength(12);
    expect(a.statements.filter((m) => m.shock).map((m) => m.month)).toEqual(['2026-05', '2026-06']);
  });
  it('ratios against the policy', () => {
    const r = Object.fromEntries(a.ratios.map((x) => [x.code, x]));
    expect(r['DSCR']).toMatchObject({ value: 1981, status: 'pass' });
    expect(r['DTI']).toMatchObject({ value: 1231, status: 'pass' });
    expect(r['CV']).toMatchObject({ value: 47, status: 'pass' });
    expect(r['STRESS_DSCR']).toMatchObject({ value: 1250, status: 'pass' });
    expect(r['PAYMENT_HISTORY']).toMatchObject({ value: 10_000, status: 'pass' });
    expect(r['MONTHS']).toMatchObject({ value: 12, status: 'pass' });
  });
  it('terms, capacity, stress, seasonality, balance sheet, collateral', () => {
    expect(a.terms).toMatchObject({ installmentCentavos: 91_680, totalRepaidCentavos: 1_100_160 });
    expect(a.capacity).toEqual({ maxInstallmentCentavos: 133_067, maxAmountCentavos: 1_450_000 });
    expect(a.stress).toMatchObject({ dropBps: 2000, salesCentavos: 1_072_000, netBusinessCentavos: 482_400, dscrMilli: 1250 });
    expect(a.seasonality).toMatchObject({ meanCentavos: 1_339_000, best: { month: '2026-09', deviationBps: 754 }, worst: { month: '2026-02', deviationBps: -590 },
      shockDropBps: 5110 });
    expect(a.balanceSheet).toMatchObject({ totalAssetsCentavos: 1_250_000, totalLiabilitiesCentavos: 240_000, equityCentavos: 1_010_000 });
    expect(a.collateral).toMatchObject({ liquidationCentavos: 270_000, coverageBps: 2700 });
    expect(a.recommendation).toMatchObject({ code: 'approve', amountCentavos: 1_000_000, suggestedReasonCode: 'APR_STANDARD' });
    expect(a.assumptions.map((x) => x.code)).toEqual(expect.arrayContaining(['SHOCK_MONTHS_EXCLUDED', 'COSTS_TYPICAL_RATIO', 'PASANAKU_NOT_LIABILITY', 'SAVINGS_NOT_SHARED']));
  });
  it('asking Bs 20 000: the stress test fails, the offer is reduced to the capacity (Bs 14 500)', () => {
    const b = analyze({ ...juana, terms: { ...DEFAULT_TERMS, amountCentavos: 2_000_000 } });
    expect(b.ratios.find((x) => x.code === 'DSCR')?.status).toBe('pass');
    expect(b.ratios.find((x) => x.code === 'STRESS_DSCR')).toMatchObject({ value: 804, status: 'fail' });
    expect(b.recommendation).toMatchObject({ code: 'approve_reduced', amountCentavos: 1_450_000, suggestedReasonCode: 'APR_REDUCED_AMOUNT' });
  });
  it('a late payer in this lender\'s history is declined', () => {
    const b = analyze({ ...juana, history: { loans: 1, reports: 12, onTime: 9, late: 3, missed: 0, maxDaysLate: 45, lastPeriod: '2025-12' as YearMonth } });
    expect(b.recommendation.code).toBe('decline');
    expect(b.recommendation.suggestedReasonCode).toBe('REJ_EXTERNAL_HISTORY');
  });
});

describe('Mario (decline) and Pedro (request information)', () => {
  it('Mario: household costs exceed what the business leaves ⇒ REJ_CAPACITY', () => {
    const a = analyze({
      ...juana,
      business: { type: 'verduras_frutas', yearsOperating: 4, gremio: null, declaredCostsCentavos: 300_000,
        assets: [{ kind: 'vehicle', description: 'Camioneta (2009)', valueCentavos: 3_800_000, acquiredYear: 2019 }] },
      months: months([4_900, 5_000, 5_100, 4_950, 5_000, 5_100, 4_900, 1_700, 1_800, 5_000, 5_200, 4_800]),
      household: { size: 3, housingMode: 'rent', amounts: { rent: 45_000, food: 110_000, school: 12_000, transport: 20_000, utilities: 10_000, health: 0 }, floors: {} },
      debts: [{ kind: 'bank_loan', formality: 'formal', monthlyCentavos: 45_000, tier: 'verified', details: { payment_centavos: 45_000, installments_left: 14 } }],
      history: noHistory,
    });
    expect(a.normal).toMatchObject({ salesCentavos: 500_000, costsCentavos: 325_000, netBusinessCentavos: 175_000, householdCentavos: 197_000 });
    expect(a.ratios.find((x) => x.code === 'DSCR')?.status).toBe('fail');
    expect(a.recommendation).toMatchObject({ code: 'decline', suggestedReasonCode: 'REJ_CAPACITY', amountCentavos: null });
    expect(a.capacity.maxInstallmentCentavos).toBe(0);
    expect(a.balanceSheet.liabilities).toEqual([{ kind: 'bank_loan', balanceCentavos: 630_000, basis: 'estimated' }]);
    expect(a.collateral.liquidationCentavos).toBe(1_900_000);
    expect(a.assumptions.map((x) => x.code)).toContain('NO_LENDER_HISTORY');
  });

  it('Pedro: no household expenses ⇒ request information, DSCR not assessed', () => {
    const a = analyze({ ...juana, household: null, debts: [], history: noHistory,
      business: { type: 'abarrotes', yearsOperating: 4, gremio: null, declaredCostsCentavos: null, assets: [] },
      months: months([10_200, 10_600, 11_000, 10_400, 10_100, 10_800, 11_200, 5_400, 5_900, 10_900, 11_300, 11_600]) });
    expect(a.normal).toMatchObject({ salesCentavos: 1_105_000, costRatioBps: 8000, householdCentavos: null, freeCashCentavos: null });
    expect(a.ratios.find((x) => x.code === 'DSCR')?.status).toBe('na');
    expect(a.recommendation).toMatchObject({ code: 'request_info', suggestedReasonCode: 'NI_OTHER' });
    expect(a.recommendation.reasons).toContain('MISSING_HOUSEHOLD');
  });
});

describe('policy', () => {
  it('config overrides integers only', () => {
    expect(policyFrom({ policy: { minDscrMilli: 1400, maxDtiBps: 'x', version: 'v2' } })).toMatchObject({ minDscrMilli: 1400, maxDtiBps: 4000, version: 'v2' });
  });
});
