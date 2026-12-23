// Fake ProfileService (owner profile, §20.4, §10.4, §11.9, §14.7): persona incomes, obligations, essentials, business
// and savings consistent with the worked examples of §14.10 (Juana: 12 verified months, May-June 2026 blockade, typical
// income Bs 13 400; Rosa: 8 statements "Declarado, con documento"; Mario: verified, thin margin). Roles: summaries by
// app_borrower / app_lender / app_staff / app_system; ceiling inputs and downgrades app_system; completeness app_borrower.
import { PERSONAS, type BorrowerPersonaKey } from '../personas.ts';
import type { BorrowerId, DocumentId, IsoDate, Uuid, YearMonth } from '../primitives.ts';
import type { CeilingInputs, IncomeMonthView, IncomeSummaryView, ProfileService } from '../services.ts';
import type { BusinessType, HousingMode, ObligationKind, Tier } from '../vocab.ts';
import { ROSA_QR_MONTHS } from './documents.fake.ts';
import { FAKE_IDS, laPazDateOf, sha256Hex, type FakeKernel } from './kernel.ts';

const SUMMARY = ['app_borrower', 'app_lender', 'app_staff', 'app_system'] as const;
const SYS = ['app_system'] as const;
const OWN = ['app_borrower'] as const;
const SHOCK = new Set(['2026-05', '2026-06']);
const LOOKBACK: readonly YearMonth[] = ['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'] as YearMonth[];

/** Monthly QR income in Bs by persona (12-month lookback, oldest first; null = no data that month). */
const MONTHLY_BS: Partial<Record<BorrowerPersonaKey, readonly (number | null)[]>> = {
  juana: [12_900, 13_300, 14_100, 12_800, 12_600, 13_200, 13_900, 6_300, 6_805, 13_100, 13_600, 14_400],
  mario: [4_900, 5_000, 5_100, 4_950, 5_000, 5_100, 4_900, 1_700, 1_800, 5_000, 5_200, 4_800],
  pedro: [10_200, 10_600, 11_000, 10_400, 10_100, 10_800, 11_200, 5_400, 5_900, 10_900, 11_300, 11_600],
  rosa: [null, null, null, null, ...ROSA_QR_MONTHS.map((m) => m.qrIn / 100)],
};

interface Obl { kind: ObligationKind; formality: 'formal' | 'informal'; monthlyEquivCentavos: number; tier: Tier }
interface Fixture {
  business: BusinessType; costsCentavos: number | null;
  essentials: { householdSize: number; housingMode: HousingMode; amounts: { rent: number; food: number; school: number; transport: number; utilities: number; health: number } } | null;
  obligations: readonly Obl[]; savings: readonly { centavos: number; tier: Tier }[];
  completeness: { verified: number; selfReported: number; missing: readonly ('income' | 'obligations' | 'essentials' | 'business')[] };
}

const bs = (n: number): number => n * 100;
const FIXTURES: Partial<Record<BorrowerPersonaKey, Fixture>> = {
  juana: { business: 'comida_preparada', costsCentavos: bs(6_000),
    essentials: { householdSize: 4, housingMode: 'own', amounts: { rent: 0, food: bs(1_400), school: bs(600), transport: bs(250), utilities: bs(160), health: bs(350) } },
    obligations: [{ kind: 'pasanaku', formality: 'informal', monthlyEquivCentavos: 43_333, tier: 'self_reported' },
      { kind: 'supplier_credit', formality: 'informal', monthlyEquivCentavos: 30_000, tier: 'self_reported' }],
    savings: [{ centavos: bs(1_500), tier: 'self_reported' }], completeness: { verified: 1, selfReported: 3, missing: [] } },
  rosa: { business: 'ropa_textiles', costsCentavos: null,
    essentials: { householdSize: 5, housingMode: 'family', amounts: { rent: 0, food: bs(900), school: bs(250), transport: bs(350), utilities: bs(150), health: bs(100) } },
    obligations: [{ kind: 'family_loan', formality: 'informal', monthlyEquivCentavos: 30_000, tier: 'self_reported' },
      { kind: 'informal_lender', formality: 'informal', monthlyEquivCentavos: 43_333, tier: 'self_reported' }],
    savings: [], completeness: { verified: 0, selfReported: 4, missing: [] } },
  mario: { business: 'verduras_frutas', costsCentavos: bs(3_000),
    essentials: { householdSize: 3, housingMode: 'rent', amounts: { rent: bs(450), food: bs(1_100), school: bs(120), transport: bs(200), utilities: bs(100), health: bs(0) } },
    obligations: [{ kind: 'bank_loan', formality: 'formal', monthlyEquivCentavos: bs(450), tier: 'verified' }],
    savings: [], completeness: { verified: 2, selfReported: 2, missing: [] } },
  pedro: { business: 'abarrotes', costsCentavos: null, essentials: null, obligations: [], savings: [],
    completeness: { verified: 1, selfReported: 1, missing: ['obligations', 'essentials'] } },
};

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? (s[(n - 1) / 2] as number) : Math.floor(((s[n / 2 - 1] as number) + (s[n / 2] as number)) / 2);
};
/** Sample coefficient of variation with 3 decimals ('0.047'). */
const cvOf = (xs: readonly number[]): string => {
  const n = xs.length;
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  return (Math.round((sd / mean) * 1000) / 1000).toFixed(3);
};

export interface FakeProfileState { downgradedUntil: Map<string, Date>; summaryIds: Map<string, Uuid>; itemIds: Map<string, Uuid> }

export function createProfileFake(k: FakeKernel): ProfileService & { readonly state: FakeProfileState } {
  const state: FakeProfileState = { downgradedUntil: new Map(), summaryIds: new Map(), itemIds: new Map() };
  const computedAt = k.clock.now();
  const keyOf = (id: BorrowerId): BorrowerPersonaKey | null => {
    if (k.seed !== 'personas') return null;
    return (Object.entries(PERSONAS.borrowers).find(([, b]) => b.id === id)?.[0] as BorrowerPersonaKey | undefined) ?? null;
  };
  const idFor = (map: Map<string, Uuid>, key: string): Uuid => {
    let v = map.get(key);
    if (!v) { v = k.uuid(); map.set(key, v); }
    return v;
  };
  const monthsOf = (key: BorrowerPersonaKey, borrowerId: string): IncomeMonthView[] => {
    const vals = MONTHLY_BS[key];
    if (!vals) return [];
    const downgraded = state.downgradedUntil.has(borrowerId);
    const out: IncomeMonthView[] = [];
    vals.forEach((v, i) => {
      if (v === null) return;
      const month = LOOKBACK[i] as YearMonth;
      const doc = key === 'rosa';
      const docIdx = ROSA_QR_MONTHS.findIndex((m) => m.month === month);
      out.push({
        month, centavos: Math.round(v * 100), tier: doc ? 'self_reported' : 'verified', evidence: doc ? 'document_attached' : null,
        source: doc ? 'statement_upload' : 'bancoa_pull', verifiedAt: doc ? null : computedAt, shockPeriodCode: SHOCK.has(month) ? 'blockade-2026-05' : null,
        flags: [...(downgraded ? ['downgraded' as const] : []), ...(key === 'pedro' && month >= '2026-07' ? ['round_trip_suspect' as const] : [])],
        sourceDocumentId: doc && docIdx >= 0 ? (FAKE_IDS.documents.rosa[docIdx] as DocumentId) : null,
      });
    });
    return out.reverse();                                     // newest first
  };
  return {
    state,
    async getIncomeSummary(tx, borrowerId) {
      k.enter('profile', 'getIncomeSummary', [borrowerId], tx, SUMMARY);
      const key = keyOf(borrowerId);
      if (!key) return null;
      const months = monthsOf(key, borrowerId);
      if (months.length === 0) return null;
      const base = months.filter((m) => !m.shockPeriodCode).slice(0, 6);
      const xs = base.map((m) => m.centavos);
      const best = base.reduce((a, b) => (b.centavos > a.centavos ? b : a));
      const worst = base.reduce((a, b) => (b.centavos < a.centavos ? b : a));
      const cv = cvOf(xs);
      const view: IncomeSummaryView = {
        summaryId: idFor(state.summaryIds, borrowerId), algoVersion: 'income-summary-v1',
        medianCentavos: median(xs), meanCentavos: Math.floor(xs.reduce((a, b) => a + b, 0) / xs.length),
        best: { month: best.month, centavos: best.centavos }, worst: { month: worst.month, centavos: worst.centavos },
        cv, variationEs: Number(cv) < 0.15 ? 'poco' : Number(cv) < 0.3 ? 'bastante' : 'mucho',
        monthsUsed: base.length, excludedShockMonths: months.filter((m) => m.shockPeriodCode).map((m) => m.month).reverse(),
        tierMix: key === 'rosa' ? 'self_reported_doc' : 'verified', months,
        inputsHashHex: sha256Hex(JSON.stringify(months.map((m) => [m.month, m.centavos, m.tier]))), computedAt,
      };
      return view;
    },
    async getCeilingInputs(tx, borrowerId): Promise<CeilingInputs> {
      k.enter('profile', 'getCeilingInputs', [borrowerId], tx, SYS);
      const key = keyOf(borrowerId);
      const f = key ? FIXTURES[key] : undefined;
      const months = key ? monthsOf(key, borrowerId) : [];
      const downgraded = state.downgradedUntil.has(borrowerId);
      return {
        asOf: laPazDateOf(k.clock.now()) as IsoDate,
        income: { summaryId: idFor(state.summaryIds, borrowerId), months: months.map((m) => ({ month: m.month, shock: m.shockPeriodCode !== null,
          items: [{ id: idFor(state.itemIds, `${borrowerId}|income|${m.month}`), centavos: m.centavos, tier: m.tier, evidence: m.evidence, downgraded }] })) },
        business: { type: f?.business ?? 'otro', costs: f?.costsCentavos != null ? { id: idFor(state.itemIds, `${borrowerId}|costs`), centavos: f.costsCentavos, tier: 'self_reported' } : null },
        essentials: f?.essentials ? { id: idFor(state.itemIds, `${borrowerId}|essentials`), householdSize: f.essentials.householdSize, housingMode: f.essentials.housingMode,
          benchmarkVersion: 'bo-b-2026-10', amounts: { ...f.essentials.amounts } } : null,
        obligations: (f?.obligations ?? []).map((o, i) => ({ id: idFor(state.itemIds, `${borrowerId}|obl|${i}`), ...o })),
        savings: (f?.savings ?? []).map((s, i) => ({ id: idFor(state.itemIds, `${borrowerId}|sav|${i}`), ...s })),
        flags: { dataQualityFlag: downgraded ? 'false_information_confirmed' : 'none', itemsInReview: 0 },
      };
    },
    async getCompleteness(tx, borrowerId) {
      k.enter('profile', 'getCompleteness', [borrowerId], tx, OWN);
      const key = keyOf(borrowerId);
      const c = key ? FIXTURES[key]?.completeness : undefined;
      const missing = c?.missing ?? ['income', 'obligations', 'essentials', 'business'];
      return { percent: Math.round(((4 - missing.length) / 4) * 100), verified: c?.verified ?? 0, selfReported: c?.selfReported ?? 0, missing: [...missing] };
    },
    async applyTierDowngrade(tx, borrowerId, input) {
      k.enter('profile', 'applyTierDowngrade', [borrowerId, input], tx, SYS);
      state.downgradedUntil.set(borrowerId, input.until);
    },
    async liftTierDowngrade(tx, borrowerId, input) {
      k.enter('profile', 'liftTierDowngrade', [borrowerId, input], tx, SYS);
      state.downgradedUntil.delete(borrowerId);
    },
  };
}
