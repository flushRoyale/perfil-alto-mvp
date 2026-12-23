// Underwriting engine (DESIGN §27.3): the lender's own internal assessment of its applicant, from the data the borrower
// consented to share and the lender's own repayment history. Pure and deterministic: integer centavos, ratios in milli
// or basis points; the only floats are inside the annuity and the CV, and leave as rounded integers. It never produces
// a score: it compares named ratios with the lender's named thresholds and lists the assumptions it used.
import type { YearMonth } from '../../../contracts/primitives.ts';
import type { BusinessType, ObligationKind, Tier } from '../../../contracts/vocab.ts';
import { COLLATERAL_KEEP_BPS, TYPICAL_COST_RATIO_BPS, type Assumption } from './assumptions.ts';
import type { CreditPolicy, ProposedTerms } from './policy.ts';

// ── input ────────────────────────────────────────────────────────────────────────────────────────────
export interface UwMonth { month: YearMonth; salesCentavos: number; tier: Tier; shock: boolean }
export interface UwDebt {
  kind: ObligationKind; formality: 'formal' | 'informal'; monthlyCentavos: number; tier: Tier;
  details: Readonly<Record<string, unknown>>;
}
export type AssetKind = 'inventory' | 'equipment' | 'vehicle' | 'other';
export interface UwInput {
  identity: { fullName: string; ci: string; verifiedAt: string } | null;
  business: { type: BusinessType; yearsOperating: number | null; gremio: string | null; declaredCostsCentavos: number | null;
    assets: readonly { kind: AssetKind; description: string; valueCentavos: number; acquiredYear: number | null }[] } | null;
  months: readonly UwMonth[];
  household: { size: number; housingMode: string; amounts: Readonly<Record<'rent' | 'food' | 'school' | 'transport' | 'utilities' | 'health', number>>;
    floors: Readonly<Partial<Record<'food' | 'transport' | 'utilities', number>>> } | null;
  debts: readonly UwDebt[];
  history: { loans: number; reports: number; onTime: number; late: number; missed: number; maxDaysLate: number; lastPeriod: YearMonth | null };
  terms: ProposedTerms;
  policy: CreditPolicy;
}

// ── output ───────────────────────────────────────────────────────────────────────────────────────────
export interface StatementMonth {
  month: YearMonth; shock: boolean; salesCentavos: number; costsCentavos: number; netBusinessCentavos: number;
  householdCentavos: number | null; debtServiceCentavos: number; freeCashCentavos: number | null; installmentCentavos: number; netCashCentavos: number | null;
}
export type RatioCode = 'MONTHS' | 'DSCR' | 'DTI' | 'CV' | 'STRESS_DSCR' | 'PAYMENT_HISTORY' | 'TERM';
export interface RatioResult {
  code: RatioCode; value: number | null; unit: 'count' | 'milli' | 'bps' | 'months';
  threshold: number; comparator: '>=' | '<='; status: 'pass' | 'fail' | 'na';
}
export type RecommendationCode = 'approve' | 'approve_reduced' | 'decline' | 'request_info';
export interface Analysis {
  normal: { months: YearMonth[]; salesCentavos: number; costsCentavos: number; costBasis: 'declared' | 'typical'; costRatioBps: number;
    netBusinessCentavos: number; householdCentavos: number | null; debtServiceCentavos: number; freeCashCentavos: number | null };
  statements: StatementMonth[];                                // oldest first
  balanceSheet: { assets: { kind: AssetKind; description: string; valueCentavos: number }[]; totalAssetsCentavos: number;
    liabilities: { kind: ObligationKind; balanceCentavos: number; basis: 'declared' | 'estimated' | 'none' }[]; totalLiabilitiesCentavos: number; equityCentavos: number };
  terms: ProposedTerms & { installmentCentavos: number; totalRepaidCentavos: number };
  capacity: { maxInstallmentCentavos: number; maxAmountCentavos: number };
  stress: { dropBps: number; salesCentavos: number; netBusinessCentavos: number; freeCashCentavos: number | null; dscrMilli: number | null };
  seasonality: { meanCentavos: number; best: { month: YearMonth; deviationBps: number } | null; worst: { month: YearMonth; deviationBps: number } | null;
    amplitudeBps: number; shockDropBps: number | null };
  collateral: { items: { kind: AssetKind; description: string; valueCentavos: number; liquidationCentavos: number }[]; liquidationCentavos: number; coverageBps: number };
  history: UwInput['history'];
  ratios: RatioResult[];
  recommendation: { code: RecommendationCode; amountCentavos: number | null; reasons: string[]; suggestedReasonCode: string };
  assumptions: Assumption[];
  missing: ('identity' | 'income' | 'household' | 'business')[];
}

// ── helpers ──────────────────────────────────────────────────────────────────────────────────────────
const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  return n % 2 ? (s[(n - 1) / 2] as number) : Math.floor(((s[n / 2 - 1] as number) + (s[n / 2] as number)) / 2);
};
const mulBps = (c: number, bps: number): number => Math.round((c * bps) / 10_000);

/** French annuity: monthly installment for `amount` at `annualRatePpm` over `n` months (rounded to the centavo). */
export function annuityInstallment(amountCentavos: number, annualRatePpm: number, n: number): number {
  if (n <= 0 || amountCentavos <= 0) return 0;
  const r = annualRatePpm / 1_000_000 / 12;
  if (r === 0) return Math.ceil(amountCentavos / n);
  return Math.round((amountCentavos * r) / (1 - (1 + r) ** -n));
}
/** Present value of `installment` per month: the largest amount that installment repays (floored to Bs 100). */
export function annuityAmount(installmentCentavos: number, annualRatePpm: number, n: number): number {
  if (n <= 0 || installmentCentavos <= 0) return 0;
  const r = annualRatePpm / 1_000_000 / 12;
  const pv = r === 0 ? installmentCentavos * n : (installmentCentavos * (1 - (1 + r) ** -n)) / r;
  return Math.floor(pv / 10_000) * 10_000;
}
/** Sample coefficient of variation in milli (0.047 → 47). */
export function cvMilli(xs: readonly number[]): number {
  if (xs.length < 2) return 0;
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  if (mean <= 0) return 0;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length - 1));
  return Math.round((sd / mean) * 1000);
}
const dscr = (available: number, service: number): number | null => (service > 0 ? Math.floor((available * 1000) / service) : null);

function liabilityOf(d: UwDebt): { balanceCentavos: number; basis: 'declared' | 'estimated' | 'none' } {
  const n = (k: string): number | null => (typeof d.details[k] === 'number' ? (d.details[k] as number) : null);
  if (d.kind === 'pasanaku') {
    const contribution = n('contribution_centavos'); const rounds = n('rounds_left');
    return d.details['turn_received'] === true && contribution !== null && rounds !== null ? { balanceCentavos: contribution * rounds, basis: 'estimated' } : { balanceCentavos: 0, basis: 'none' };
  }
  const balance = n('balance_centavos');
  if (balance !== null) return { balanceCentavos: balance, basis: 'declared' };
  const payment = n('payment_centavos'); const left = n('installments_left');
  if (payment !== null && left !== null) return { balanceCentavos: payment * left, basis: 'estimated' };
  return { balanceCentavos: 0, basis: 'none' };
}

// ── the analysis ─────────────────────────────────────────────────────────────────────────────────────
export function analyze(i: UwInput): Analysis {
  const pol = i.policy;
  const assumptions: Assumption[] = [{ code: 'NORMAL_MONTH_MEDIAN', params: {} }];
  const missing: Analysis['missing'] = [];
  if (!i.identity) missing.push('identity');
  if (!i.business) missing.push('business');
  if (!i.household) missing.push('household');

  // sales: normal month = median of the newest 6 non-shock months
  const months = [...i.months].sort((a, b) => (a.month < b.month ? -1 : a.month > b.month ? 1 : 0));
  const nonShock = months.filter((m) => !m.shock);
  const normalMonths = [...nonShock].reverse().slice(0, 6);
  const sales = median(normalMonths.map((m) => m.salesCentavos));
  if (months.length === 0) missing.push('income');
  const shockMonths = months.filter((m) => m.shock).map((m) => m.month);
  if (shockMonths.length) assumptions.push({ code: 'SHOCK_MONTHS_EXCLUDED', params: { months: shockMonths.join(',') } });

  // costs: max(declared, typical ratio × sales); both scale with sales month by month
  const type: BusinessType = i.business?.type ?? 'otro';
  const ratioBps = TYPICAL_COST_RATIO_BPS[type];
  const declared = i.business?.declaredCostsCentavos ?? null;
  const declaredBps = declared !== null && sales > 0 ? Math.round((declared * 10_000) / sales) : 0;
  const costBasis: 'declared' | 'typical' = declared !== null && declaredBps >= ratioBps ? 'declared' : 'typical';
  const costRatio = costBasis === 'declared' ? declaredBps : ratioBps;
  assumptions.push(costBasis === 'declared' ? { code: 'COSTS_DECLARED', params: { declaredBps, ratioBps } } : { code: 'COSTS_TYPICAL_RATIO', params: { ratioBps, declaredBps } });
  assumptions.push({ code: 'COSTS_SCALE_WITH_SALES', params: {} });
  const costsAt = (s: number): number => mulBps(s, costRatio);

  // household: declared, floored at the benchmark p10 where below
  let household: number | null = null;
  if (i.household) {
    const floored: string[] = [];
    let sum = 0;
    for (const [k, v] of Object.entries(i.household.amounts) as [keyof UwInput['household'] & string, number][]) {
      const floor = (i.household.floors as Record<string, number | undefined>)[k];
      if (floor !== undefined && v < floor) { sum += floor; floored.push(k); } else sum += v;
    }
    household = sum;
    if (floored.length) assumptions.push({ code: 'HOUSEHOLD_FLOORED', params: { categories: floored.join(',') } });
  } else assumptions.push({ code: 'HOUSEHOLD_MISSING', params: {} });

  const debtService = i.debts.reduce((a, d) => a + d.monthlyCentavos, 0);
  const installment = annuityInstallment(i.terms.amountCentavos, i.terms.annualRatePpm, i.terms.termMonths);
  assumptions.push({ code: 'ANNUITY_INSTALLMENT', params: { annualRatePpm: i.terms.annualRatePpm, termMonths: i.terms.termMonths } });

  const nbi = sales - costsAt(sales);
  const free = household === null ? null : nbi - household - debtService;
  const statements: StatementMonth[] = months.map((m) => {
    const c = costsAt(m.salesCentavos);
    const net = m.salesCentavos - c;
    const fc = household === null ? null : net - household - debtService;
    return { month: m.month, shock: m.shock, salesCentavos: m.salesCentavos, costsCentavos: c, netBusinessCentavos: net, householdCentavos: household,
      debtServiceCentavos: debtService, freeCashCentavos: fc, installmentCentavos: installment, netCashCentavos: fc === null ? null : fc - installment };
  });

  // ratios on the normal month
  const available = household === null ? null : nbi - household;
  const dscrMilli = available === null ? null : dscr(available, debtService + installment);
  const dtiBps = sales > 0 ? Math.round(((debtService + installment) * 10_000) / sales) : null;
  const cv = cvMilli(normalMonths.map((m) => m.salesCentavos));

  // stress: sales −drop, costs scale
  const stressSales = sales - mulBps(sales, pol.stressSalesDropBps);
  const stressNbi = stressSales - costsAt(stressSales);
  const stressFree = household === null ? null : stressNbi - household - debtService;
  const stressDscr = household === null ? null : dscr(stressNbi - household, debtService + installment);
  assumptions.push({ code: 'STRESS_SALES_DROP', params: { dropBps: pol.stressSalesDropBps } });

  // capacity at the policy minimums (normal and stressed)
  let maxInstallment = 0;
  if (household !== null) {
    const byNormal = Math.floor(((nbi - household) * 1000) / pol.minDscrMilli) - debtService;
    const byStress = Math.floor(((stressNbi - household) * 1000) / pol.minStressDscrMilli) - debtService;
    maxInstallment = Math.max(0, Math.min(byNormal, byStress));
  }
  const maxAmount = annuityAmount(maxInstallment, i.terms.annualRatePpm, i.terms.termMonths);

  // seasonality over every non-shock month
  const mean = nonShock.length ? Math.floor(nonShock.reduce((a, m) => a + m.salesCentavos, 0) / nonShock.length) : 0;
  const best = nonShock.length ? nonShock.reduce((a, b) => (b.salesCentavos > a.salesCentavos ? b : a)) : null;
  const worst = nonShock.length ? nonShock.reduce((a, b) => (b.salesCentavos < a.salesCentavos ? b : a)) : null;
  const dev = (x: number): number => (mean > 0 ? Math.round(((x - mean) * 10_000) / mean) : 0);
  const shockAvg = shockMonths.length ? Math.floor(months.filter((m) => m.shock).reduce((a, m) => a + m.salesCentavos, 0) / shockMonths.length) : null;

  // balance sheet (business assets; savings are never shared) and collateral
  const assets = (i.business?.assets ?? []).map((a) => ({ kind: a.kind, description: a.description, valueCentavos: a.valueCentavos }));
  const liabilities = i.debts.map((d) => ({ kind: d.kind, ...liabilityOf(d) }));
  if (liabilities.some((l) => l.basis === 'estimated')) assumptions.push({ code: 'DEBT_BALANCE_ESTIMATED', params: {} });
  if (i.debts.some((d) => d.kind === 'pasanaku' && d.details['turn_received'] !== true)) assumptions.push({ code: 'PASANAKU_NOT_LIABILITY', params: {} });
  assumptions.push({ code: 'SAVINGS_NOT_SHARED', params: {} });
  const totalAssets = assets.reduce((a, x) => a + x.valueCentavos, 0);
  const totalLiabilities = liabilities.reduce((a, x) => a + x.balanceCentavos, 0);
  const collItems = assets.filter((a) => COLLATERAL_KEEP_BPS[a.kind] > 0).map((a) => ({ ...a, liquidationCentavos: mulBps(a.valueCentavos, COLLATERAL_KEEP_BPS[a.kind]) }));
  const liquidation = collItems.reduce((a, x) => a + x.liquidationCentavos, 0);
  assumptions.push({ code: 'COLLATERAL_HAIRCUTS', params: {} });
  if (i.history.reports === 0) assumptions.push({ code: 'NO_LENDER_HISTORY', params: {} });

  // ratios against the policy
  const onTimeBps = i.history.reports > 0 ? Math.round((i.history.onTime * 10_000) / i.history.reports) : null;
  const historyOk = onTimeBps === null ? null : onTimeBps >= pol.minOnTimeBps && i.history.maxDaysLate <= pol.maxDaysLate && i.history.missed === 0;
  const st = (ok: boolean | null): RatioResult['status'] => (ok === null ? 'na' : ok ? 'pass' : 'fail');
  const ratios: RatioResult[] = [
    { code: 'MONTHS', value: months.length, unit: 'count', threshold: pol.minMonths, comparator: '>=', status: st(months.length >= pol.minMonths) },
    { code: 'DSCR', value: dscrMilli, unit: 'milli', threshold: pol.minDscrMilli, comparator: '>=', status: st(dscrMilli === null ? (household === null ? null : false) : dscrMilli >= pol.minDscrMilli) },
    { code: 'DTI', value: dtiBps, unit: 'bps', threshold: pol.maxDtiBps, comparator: '<=', status: st(dtiBps === null ? null : dtiBps <= pol.maxDtiBps) },
    { code: 'CV', value: cv, unit: 'milli', threshold: pol.maxCvMilli, comparator: '<=', status: st(normalMonths.length < 2 ? null : cv <= pol.maxCvMilli) },
    { code: 'STRESS_DSCR', value: stressDscr, unit: 'milli', threshold: pol.minStressDscrMilli, comparator: '>=', status: st(stressDscr === null ? (household === null ? null : false) : stressDscr >= pol.minStressDscrMilli) },
    { code: 'PAYMENT_HISTORY', value: onTimeBps, unit: 'bps', threshold: pol.minOnTimeBps, comparator: '>=', status: st(historyOk) },
    { code: 'TERM', value: i.terms.termMonths, unit: 'months', threshold: pol.maxTermMonths, comparator: '<=', status: st(i.terms.termMonths <= pol.maxTermMonths) },
  ];
  const fail = (c: RatioCode): boolean => ratios.find((r) => r.code === c)?.status === 'fail';

  // recommendation (rules over the thresholds; the decision stays with the credit committee)
  const reasons: string[] = [];
  let rec: RecommendationCode;
  let amount: number | null = null;
  let suggested = 'APR_STANDARD';
  if (missing.includes('identity') || missing.includes('income') || missing.includes('household') || fail('MONTHS')) {
    rec = 'request_info';
    suggested = fail('MONTHS') || missing.includes('income') ? 'NI_MORE_INCOME_MONTHS' : 'NI_OTHER';
    for (const m of missing) reasons.push(`MISSING_${m.toUpperCase()}`);
    if (fail('MONTHS')) reasons.push('FEW_MONTHS');
  } else if (available !== null && available <= debtService) {
    rec = 'decline'; suggested = 'REJ_CAPACITY'; reasons.push('NO_CAPACITY');
  } else if (fail('DTI') && maxInstallment === 0) {
    rec = 'decline'; suggested = 'REJ_OVER_INDEBTED'; reasons.push('DTI_FAIL');
  } else if (fail('PAYMENT_HISTORY')) {
    rec = 'decline'; suggested = 'REJ_EXTERNAL_HISTORY'; reasons.push('HISTORY_FAIL');
  } else if (fail('DSCR') || fail('STRESS_DSCR') || fail('DTI') || fail('TERM')) {
    if (maxAmount >= pol.minLoanCentavos && !fail('TERM')) {
      rec = 'approve_reduced'; amount = Math.min(maxAmount, i.terms.amountCentavos); suggested = 'APR_REDUCED_AMOUNT';
    } else { rec = 'decline'; suggested = 'REJ_CAPACITY'; }
    for (const c of ['DSCR', 'STRESS_DSCR', 'DTI', 'TERM'] as const) if (fail(c)) reasons.push(`${c}_FAIL`);
  } else {
    rec = 'approve'; amount = i.terms.amountCentavos; reasons.push('ALL_PASS');
  }
  if (fail('CV')) reasons.push('CV_HIGH');

  return {
    normal: { months: normalMonths.map((m) => m.month).sort(), salesCentavos: sales, costsCentavos: costsAt(sales), costBasis, costRatioBps: costRatio,
      netBusinessCentavos: nbi, householdCentavos: household, debtServiceCentavos: debtService, freeCashCentavos: free },
    statements,
    balanceSheet: { assets, totalAssetsCentavos: totalAssets, liabilities, totalLiabilitiesCentavos: totalLiabilities, equityCentavos: totalAssets - totalLiabilities },
    terms: { ...i.terms, installmentCentavos: installment, totalRepaidCentavos: installment * i.terms.termMonths },
    capacity: { maxInstallmentCentavos: maxInstallment, maxAmountCentavos: maxAmount },
    stress: { dropBps: pol.stressSalesDropBps, salesCentavos: stressSales, netBusinessCentavos: stressNbi, freeCashCentavos: stressFree, dscrMilli: stressDscr },
    seasonality: { meanCentavos: mean, best: best ? { month: best.month, deviationBps: dev(best.salesCentavos) } : null,
      worst: worst ? { month: worst.month, deviationBps: dev(worst.salesCentavos) } : null,
      amplitudeBps: best && worst && mean > 0 ? Math.round(((best.salesCentavos - worst.salesCentavos) * 10_000) / mean) : 0,
      shockDropBps: shockAvg !== null && sales > 0 ? Math.round(((sales - shockAvg) * 10_000) / sales) : null },
    collateral: { items: collItems, liquidationCentavos: liquidation, coverageBps: i.terms.amountCentavos > 0 ? Math.round((liquidation * 10_000) / i.terms.amountCentavos) : 0 },
    history: i.history,
    ratios,
    recommendation: { code: rec, amountCentavos: amount, reasons, suggestedReasonCode: suggested },
    assumptions,
    missing,
  };
}
