// income-summary-v1 (DESIGN §11.9, §14.8): the "typical month" of a borrower. Base = the 6 newest months outside a
// registered shock period (blockade months are excluded, never hidden). Median (floor of the two middle values for an
// even count), mean (floor), best and worst month, sample coefficient of variation as a 3-decimal string. Integer
// centavos everywhere; the only float is inside the CV, which leaves as a string.
import type { DocumentId, YearMonth } from '../../contracts/primitives.ts';
import type { DataItemFlag, DataSource, Evidence, Tier } from '../../contracts/vocab.ts';

export const ALGO_VERSION = 'income-summary-v1' as const;
export const BASE_MONTHS = 6;

export interface SummaryMonth {
  month: YearMonth; centavos: number; tier: Tier; evidence: Evidence | null; source: DataSource; verifiedAt: string | null;
  shockPeriodCode: string | null; flags: DataItemFlag[]; sourceDocumentId: DocumentId | null; itemId: string;
}
export interface SummaryStats {
  algoVersion: typeof ALGO_VERSION;
  medianCentavos: number; meanCentavos: number;
  best: { month: YearMonth; centavos: number }; worst: { month: YearMonth; centavos: number };
  cv: string; variationEs: 'poco' | 'bastante' | 'mucho';
  monthsUsed: number; excludedShockMonths: YearMonth[];
  tierMix: 'verified' | 'mixed' | 'self_reported_doc';
  months: SummaryMonth[];                                     // newest first
}

export function medianOf(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  return n % 2 ? (s[(n - 1) / 2] as number) : Math.floor(((s[n / 2 - 1] as number) + (s[n / 2] as number)) / 2);
}

/** Sample coefficient of variation (sd / mean) with 3 decimals, e.g. '0.047'; '0.000' for fewer than 2 values. */
export function cvOf(xs: readonly number[]): string {
  const n = xs.length;
  if (n < 2) return '0.000';
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  if (mean <= 0) return '0.000';
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  return (Math.round((sd / mean) * 1000) / 1000).toFixed(3);
}

export const variationEs = (cv: string): SummaryStats['variationEs'] => (Number(cv) < 0.15 ? 'poco' : Number(cv) < 0.3 ? 'bastante' : 'mucho');

/** Null when there is no usable month. `months` may come in any order. */
export function computeSummary(input: readonly SummaryMonth[]): SummaryStats | null {
  const months = [...input].sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0));
  const base = months.filter((m) => !m.shockPeriodCode).slice(0, BASE_MONTHS);
  if (base.length === 0) return null;
  const xs = base.map((m) => m.centavos);
  const best = base.reduce((a, b) => (b.centavos > a.centavos ? b : a));
  const worst = base.reduce((a, b) => (b.centavos < a.centavos ? b : a));
  const cv = cvOf(xs);
  const tiers = new Set(months.map((m) => (m.tier === 'verified' ? 'verified' : m.evidence ? 'doc' : 'other')));
  const tierMix = tiers.size === 1 && tiers.has('verified') ? 'verified' : tiers.size === 1 && tiers.has('doc') ? 'self_reported_doc' : 'mixed';
  return {
    algoVersion: ALGO_VERSION,
    medianCentavos: medianOf(xs), meanCentavos: Math.floor(xs.reduce((a, b) => a + b, 0) / xs.length),
    best: { month: best.month, centavos: best.centavos }, worst: { month: worst.month, centavos: worst.centavos },
    cv, variationEs: variationEs(cv), monthsUsed: base.length,
    excludedShockMonths: months.filter((m) => m.shockPeriodCode).map((m) => m.month).sort(),
    tierMix, months,
  };
}
