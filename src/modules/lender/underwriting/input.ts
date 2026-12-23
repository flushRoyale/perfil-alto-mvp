// Builds the engine input (DESIGN §27.3) from what the lender may see: the scoped sections of the consent (§8.3 JSON),
// the lender's own core-banking repayment history (lender_core_history, RLS: own lender + effective consent + access
// event) and the household benchmark floors. Runs inside withApplicationConsent's transaction, after recordAccess.
import type { ScopedSection } from '../../../contracts/module.ts';
import type { ReferenceDataService, Tx } from '../../../contracts/platform.ts';
import type { BorrowerId, YearMonth } from '../../../contracts/primitives.ts';
import type { BusinessType, ObligationKind, Tier } from '../../../contracts/vocab.ts';
import { sql } from '../../../platform/db/sql.ts';
import type { AssetKind, UwDebt, UwInput } from './engine.ts';
import type { CreditPolicy, ProposedTerms } from './policy.ts';

const BENCHMARK_VERSION = 'bo-b-2026-10';
type J = Record<string, unknown>;
const obj = (x: unknown): J => (x && typeof x === 'object' ? (x as J) : {});
const num = (x: unknown): number | null => (typeof x === 'number' && Number.isSafeInteger(x) ? x : null);
const str = (x: unknown): string | null => (typeof x === 'string' ? x : null);

export async function readHistory(tx: Tx, borrowerId: BorrowerId): Promise<UwInput['history']> {
  const rows = await tx.query<{ loan_ref: string; period: YearMonth; status: string; days_late: number }>(sql`SELECT loan_ref, period, status, days_late
    FROM lender_core_history WHERE borrower_id = ${borrowerId} AND lender_id = app_lender_id() ORDER BY period`);
  const reports = rows.filter((r) => r.status !== 'paid_off');
  return {
    loans: new Set(rows.map((r) => r.loan_ref)).size, reports: reports.length,
    onTime: reports.filter((r) => r.status === 'on_time' || r.status === 'reprogrammed_ds5630').length,   // DS 5630 reprogramming is neutral (§14.8)
    late: reports.filter((r) => r.status === 'late').length, missed: reports.filter((r) => r.status === 'missed').length,
    maxDaysLate: reports.reduce((a, r) => Math.max(a, r.days_late), 0), lastPeriod: rows.length ? (rows[rows.length - 1] as { period: YearMonth }).period : null,
  };
}

export function inputFrom(o: { sections: readonly ScopedSection[]; history: UwInput['history']; terms: ProposedTerms; policy: CreditPolicy;
  reference: Pick<ReferenceDataService, 'benchmarks'> }): UwInput {
  const s = (t: ScopedSection['scopeType']): J | null => {
    const x = o.sections.find((y) => y.scopeType === t);
    return x ? (x.json as J) : null;
  };
  const id = s('identity');
  const identity = id ? (() => {
    const ci = obj(obj(id['ci'])['value']);
    return { fullName: str(obj(id['full_name'])['value']) ?? '', ci: [ci['number'], ci['complement'], ci['expedition']].filter(Boolean).join(' '),
      verifiedAt: str(obj(id['full_name'])['verified_at']) ?? '' };
  })() : null;
  const bu = s('business');
  const business = bu ? {
    type: (str(bu['business_type']) ?? 'otro') as BusinessType, yearsOperating: num(bu['years_operating']), gremio: str(obj(bu['gremio'])['name']),
    declaredCostsCentavos: num(obj(bu['costs_month'])['value_centavos']),
    assets: (Array.isArray(bu['assets']) ? bu['assets'] : []).map((a) => ({ kind: (str(obj(a)['kind']) ?? 'other') as AssetKind, description: str(obj(a)['description']) ?? '',
      valueCentavos: num(obj(a)['value_centavos']) ?? 0, acquiredYear: num(obj(a)['acquired_year']) })),
  } : null;
  const inc = s('income');
  const months = (inc && Array.isArray(inc['months']) ? inc['months'] : []).map((m) => ({ month: str(obj(m)['month']) as YearMonth, salesCentavos: num(obj(m)['centavos']) ?? 0,
    tier: (str(obj(m)['tier']) ?? 'self_reported') as Tier, shock: !!obj(m)['shock_period'] }));
  const es = s('essentials');
  let household: UwInput['household'] = null;
  if (es) {
    const size = num(es['household_size']) ?? 1;
    const a = obj(es['amounts_centavos']);
    const floors: Partial<Record<'food' | 'transport' | 'utilities', number>> = {};
    for (const cat of ['food', 'transport', 'utilities'] as const) {
      const row = o.reference.benchmarks(BENCHMARK_VERSION).find((r) => r.category === cat && size >= r.hhMin && size <= r.hhMax);
      if (row) floors[cat] = row.p10Centavos;
    }
    household = { size, housingMode: str(es['housing_mode']) ?? '', floors,
      amounts: { rent: num(a['rent']) ?? 0, food: num(a['food']) ?? 0, school: num(a['school']) ?? 0, transport: num(a['transport']) ?? 0,
        utilities: num(a['utilities']) ?? 0, health: num(a['health']) ?? 0 } };
  }
  const ob = s('obligations');
  const debts: UwDebt[] = (ob && Array.isArray(ob['items']) ? ob['items'] : []).map((d) => {
    const kind = (str(obj(d)['kind']) ?? 'other') as ObligationKind;
    return { kind, formality: kind === 'bank_loan' ? 'formal' : 'informal', monthlyCentavos: num(obj(d)['monthly_equivalent_centavos']) ?? 0,
      tier: (str(obj(d)['tier']) ?? 'self_reported') as Tier, details: obj(obj(d)['details']) };
  });
  return { identity, business, months, household, debts, history: o.history, terms: o.terms, policy: o.policy };
}

/** Officer inputs from the query string: monto (Bs), plazo (months), tasa (% a year). Out-of-range values fall back. */
export function termsFrom(q: Readonly<Record<string, unknown>>, d: ProposedTerms): ProposedTerms {
  const int = (x: unknown, min: number, max: number): number | null => {
    if (typeof x !== 'string' || !/^\d{1,9}$/.test(x)) return null;
    const n = Number(x);
    return n >= min && n <= max ? n : null;
  };
  const amount = int(q['monto'], 500, 500_000);
  const term = int(q['plazo'], 1, 60);
  const rate = typeof q['tasa'] === 'string' && /^\d{1,2}(\.\d{1,2})?$/.test(q['tasa']) && Number(q['tasa']) <= 60 ? Math.round(Number(q['tasa']) * 10_000) : null;
  return { amountCentavos: amount !== null ? amount * 100 : d.amountCentavos, termMonths: term ?? d.termMonths, annualRatePpm: rate ?? d.annualRatePpm };
}
