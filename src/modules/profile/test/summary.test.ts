// income-summary-v1 vectors (§11.9, §14.10): Juana's typical month Bs 13 400, the blockade months excluded, best/worst,
// the even/odd median rule, CV formatting, tier mix.
import { describe, expect, it } from 'vitest';
import type { YearMonth } from '../../../contracts/primitives.ts';
import { LOOKBACK, PROFILE_SEED } from '../seedData.ts';
import { computeSummary, cvOf, medianOf, type SummaryMonth } from '../summary.ts';

const month = (m: string, bs: number, o: Partial<SummaryMonth> = {}): SummaryMonth => ({
  month: m as YearMonth, centavos: bs * 100, tier: 'verified', evidence: null, source: 'bancoa_pull', verifiedAt: '2026-10-02T03:00:00.000Z',
  shockPeriodCode: m === '2026-05' || m === '2026-06' ? 'blockade-2026-05' : null, flags: [], sourceDocumentId: null, itemId: `i-${m}`, ...o,
});
const persona = (k: 'juana' | 'mario' | 'pedro') => (PROFILE_SEED[k]?.qrMonthlyBs ?? []).map((v, i) => month(LOOKBACK[i] as string, v));

describe('income-summary-v1', () => {
  it('Juana: median Bs 13 400 over the 6 newest non-blockade months, best Sep, worst Feb', () => {
    const s = computeSummary(persona('juana'));
    expect(s).toMatchObject({ algoVersion: 'income-summary-v1', medianCentavos: 1_340_000, monthsUsed: 6, tierMix: 'verified', variationEs: 'poco' });
    expect(s?.best).toEqual({ month: '2026-09', centavos: 1_440_000 });
    expect(s?.worst).toEqual({ month: '2026-02', centavos: 1_260_000 });
    expect(s?.excludedShockMonths).toEqual(['2026-05', '2026-06']);
    expect(s?.meanCentavos).toBe(1_346_666);
    expect(s?.cv).toBe('0.047');
    expect(s?.months[0]?.month).toBe('2026-09');                 // newest first
    expect(s?.months).toHaveLength(12);                            // shock months kept, flagged, not hidden
  });

  it('Mario and Pedro', () => {
    expect(computeSummary(persona('mario'))?.medianCentavos).toBe(500_000);
    expect(computeSummary(persona('pedro'))?.medianCentavos).toBe(1_105_000);
  });

  it('median: odd count takes the middle, even count floors the mean of the two middle values', () => {
    expect(medianOf([3, 1, 2])).toBe(2);
    expect(medianOf([1, 2, 3, 6])).toBe(2);
    expect(medianOf([101, 102])).toBe(101);
    expect(medianOf([])).toBe(0);
  });

  it('CV is a 3-decimal string; fewer than 2 months gives 0.000', () => {
    expect(cvOf([100, 100, 100])).toBe('0.000');
    expect(cvOf([100])).toBe('0.000');
    expect(cvOf([50, 150])).toBe('0.707');
  });

  it('only blockade months ⇒ no summary; mixed tiers ⇒ mixed', () => {
    expect(computeSummary([month('2026-05', 1000), month('2026-06', 900)])).toBeNull();
    const mixed = computeSummary([month('2026-08', 1000), month('2026-09', 1200, { tier: 'self_reported', source: 'statement_upload', evidence: 'document_attached' })]);
    expect(mixed?.tierMix).toBe('mixed');
  });
});
