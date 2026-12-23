// Lender credit policy thresholds (DESIGN §27.3). Defaults below; `config.modules.lender.policy` overrides any field.
// Integers only: ratios in milli (1.25 → 1250) or basis points (40 % → 4000), money in centavos.
export interface CreditPolicy {
  version: string;
  minDscrMilli: number;            // debt-service coverage on the normal month
  minStressDscrMilli: number;      // coverage with sales −stressSalesDropBps
  maxDtiBps: number;               // total debt service / sales
  maxCvMilli: number;              // revenue volatility (coefficient of variation)
  minMonths: number;               // months of sales data
  maxTermMonths: number;
  minOnTimeBps: number;            // share of this lender's repayment reports on time
  maxDaysLate: number;             // worst days late in this lender's history
  stressSalesDropBps: number;      // stress scenario
  minLoanCentavos: number;         // below this a reduced offer is not worth making
}

export const DEFAULT_POLICY: CreditPolicy = {
  version: 'bancoa-mvp-2026-12 (synthetic)',
  minDscrMilli: 1250, minStressDscrMilli: 1000, maxDtiBps: 4000, maxCvMilli: 350, minMonths: 6, maxTermMonths: 36,
  minOnTimeBps: 9000, maxDaysLate: 30, stressSalesDropBps: 2000, minLoanCentavos: 100_000,
};

export interface ProposedTerms { amountCentavos: number; termMonths: number; annualRatePpm: number }
export const DEFAULT_TERMS: ProposedTerms = { amountCentavos: 1_000_000, termMonths: 12, annualRatePpm: 180_000 };

const INT_KEYS = ['minDscrMilli', 'minStressDscrMilli', 'maxDtiBps', 'maxCvMilli', 'minMonths', 'maxTermMonths', 'minOnTimeBps', 'maxDaysLate',
  'stressSalesDropBps', 'minLoanCentavos'] as const;

/** Defaults ⊕ config overrides (integers ≥ 0 only; anything else is ignored). */
export function policyFrom(config: Readonly<Record<string, unknown>>): CreditPolicy {
  const o = (config['policy'] ?? {}) as Record<string, unknown>;
  const p: CreditPolicy = { ...DEFAULT_POLICY };
  for (const k of INT_KEYS) { const x = o[k]; if (typeof x === 'number' && Number.isSafeInteger(x) && x >= 0) p[k] = x; }
  if (typeof o['version'] === 'string' && o['version'].length <= 60) p.version = o['version'];
  return p;
}
