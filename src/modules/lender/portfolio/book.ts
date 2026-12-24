// Portfolio view data (DESIGN §27.5): a SIMULATED synthetic book of 50 Banco A micro-merchant loans, generated
// deterministically in memory (a fixed-seed xorshift; no database rows, no real or persona borrowers). Each merchant is
// run through the same underwriting engine, grouped into internal risk tiers by DSCR, and given an expected loss
// EL = PD × LGD × EAD under assumed PD / LGD per tier. Internal to the lender: never shown to a borrower or another lender.
import type { YearMonth } from '../../../contracts/primitives.ts';
import type { BusinessType } from '../../../contracts/vocab.ts';
import { TYPICAL_COST_RATIO_BPS } from '../underwriting/assumptions.ts';
import { analyze, annuityAmount, type UwInput } from '../underwriting/engine.ts';
import { DEFAULT_POLICY } from '../underwriting/policy.ts';

export type RiskTier = 'bajo' | 'moderado' | 'elevado' | 'alto';
export const TIERS: readonly RiskTier[] = ['bajo', 'moderado', 'elevado', 'alto'];
/** Assumed annual default rate (PD, bps) per internal tier, synthetic placeholders a lender would calibrate. */
export const PD_BPS: Readonly<Record<RiskTier, number>> = { bajo: 150, moderado: 350, elevado: 700, alto: 1500 };
/** Loss given default (bps): unsecured vs. collateral covering at least half of the balance at liquidation value. */
export const LGD_BPS = { unsecured: 4500, secured: 3000 } as const;
/** Tier floors on the normal-month DSCR (milli). */
export const TIER_DSCR_FLOOR: Readonly<Record<Exclude<RiskTier, 'alto'>, number>> = { bajo: 2000, moderado: 1500, elevado: 1250 };

export interface BookLoan {
  loanRef: string; business: BusinessType; termMonths: number; monthsLeft: number;
  amountCentavos: number; eadCentavos: number; dscrMilli: number | null; stressDscrMilli: number | null;
  secured: boolean; tier: RiskTier; pdBps: number; lgdBps: number; elCentavos: number;
}
export interface TierRow { tier: RiskTier; loans: number; eadCentavos: number; elCentavos: number; avgDscrMilli: number | null; pdBps: number }
export interface Book { asOf: string; loans: BookLoan[]; tiers: TierRow[]; totals: { loans: number; eadCentavos: number; elCentavos: number; elBps: number } }

function xorshift(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 0x1_0000_0000; };
}

const TYPES: readonly BusinessType[] = ['comida_preparada', 'abarrotes', 'ropa_textiles', 'verduras_frutas', 'carne_pollo', 'servicios', 'artesania'];
const LOOKBACK = ['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'];

export function tierOf(dscrMilli: number | null): RiskTier {
  if (dscrMilli === null) return 'alto';
  if (dscrMilli >= TIER_DSCR_FLOOR.bajo) return 'bajo';
  if (dscrMilli >= TIER_DSCR_FLOOR.moderado) return 'moderado';
  if (dscrMilli >= TIER_DSCR_FLOOR.elevado) return 'elevado';
  return 'alto';
}

/** The simulated book (same output for the same seed). */
export function buildBook(seed = 20261223, size = 50): Book {
  const rnd = xorshift(seed);
  const between = (a: number, b: number): number => Math.floor(a + rnd() * (b - a + 1));
  const loans: BookLoan[] = [];
  for (let i = 0; i < size; i++) {
    const business = TYPES[between(0, TYPES.length - 1)] as BusinessType;
    const normal = between(30, 200) * 10_000;                        // Bs 3,000 – 20,000 a month
    const months = LOOKBACK.map((m) => {
      const shock = m === '2026-05' || m === '2026-06';
      const factor = shock ? between(40, 65) : between(90, 110);
      return { month: m as YearMonth, salesCentavos: Math.round((normal * factor) / 100), tier: 'verified' as const, shock };
    });
    const ratio = TYPICAL_COST_RATIO_BPS[business];
    const declared = Math.round((normal * (ratio + between(-800, 400))) / 10_000);
    // household, existing debt and the loan are sized against what the business leaves (a lender's book, not a random draw)
    const nbi = normal - Math.round((normal * ratio) / 10_000);
    const hh = Math.round((nbi * between(35, 62)) / 100);
    const size2 = between(2, 6);
    const share = (pct: number): number => Math.round((hh * pct) / 100);
    const household = { size: size2, housingMode: 'own', floors: {},
      amounts: { rent: share(12), food: share(48), school: share(10), transport: share(12), utilities: share(10), health: hh - share(12) - share(48) - share(10) - share(12) - share(10) } };
    const debtTotal = Math.round((nbi * between(0, 8)) / 100);
    const debts = debtTotal > 0 ? [{ kind: 'supplier_credit' as const, formality: 'informal' as const, monthlyCentavos: debtTotal, tier: 'self_reported' as const,
      details: { balance_centavos: debtTotal * between(3, 8) } }] : [];
    const termMonths = [12, 18, 24][between(0, 2)] as number;
    const installment = Math.round((nbi * between(12, 36)) / 100);
    const amount = Math.max(300_000, annuityAmount(installment, 180_000, termMonths));
    const monthsLeft = between(1, termMonths);
    const vehicle = rnd() < 0.2;
    const input: UwInput = {
      identity: { fullName: `Comerciante sintético ${i + 1}`, ci: 'sintético', verifiedAt: '2026-10-01T00:00:00.000Z' },
      business: { type: business, yearsOperating: between(1, 20), gremio: null, declaredCostsCentavos: declared,
        assets: vehicle ? [{ kind: 'vehicle', description: 'Vehículo', valueCentavos: between(150, 450) * 10_000, acquiredYear: null }] : [] },
      months, household, debts,
      history: { loans: 1, reports: termMonths - monthsLeft, onTime: termMonths - monthsLeft, late: 0, missed: 0, maxDaysLate: 0, lastPeriod: null },
      terms: { amountCentavos: amount, termMonths, annualRatePpm: 180_000 }, policy: DEFAULT_POLICY,
    };
    const a = analyze(input);
    const dscr = a.ratios.find((r) => r.code === 'DSCR')?.value ?? null;
    const ead = Math.round((amount * monthsLeft) / termMonths);      // straight-line balance (assumption)
    const secured = a.collateral.liquidationCentavos * 2 >= ead;
    const tier = tierOf(dscr);
    const pd = PD_BPS[tier];
    const lgd = secured ? LGD_BPS.secured : LGD_BPS.unsecured;
    loans.push({ loanRef: `BCA-L-${String(100 + i * 17).padStart(6, '0')}`, business, termMonths, monthsLeft, amountCentavos: amount, eadCentavos: ead,
      dscrMilli: dscr, stressDscrMilli: a.stress.dscrMilli, secured, tier, pdBps: pd, lgdBps: lgd,
      elCentavos: Math.round((ead * pd * lgd) / 100_000_000) });
  }
  const tiers = TIERS.map((t) => {
    const xs = loans.filter((l) => l.tier === t);
    const withDscr = xs.filter((l) => l.dscrMilli !== null);
    return { tier: t, loans: xs.length, eadCentavos: xs.reduce((s, l) => s + l.eadCentavos, 0), elCentavos: xs.reduce((s, l) => s + l.elCentavos, 0),
      avgDscrMilli: withDscr.length ? Math.round(withDscr.reduce((s, l) => s + (l.dscrMilli as number), 0) / withDscr.length) : null, pdBps: PD_BPS[t] };
  });
  const ead = loans.reduce((s, l) => s + l.eadCentavos, 0);
  const el = loans.reduce((s, l) => s + l.elCentavos, 0);
  return { asOf: '2026-10-01', loans, tiers, totals: { loans: loans.length, eadCentavos: ead, elCentavos: el, elBps: ead > 0 ? Math.round((el * 10_000) / ead) : 0 } };
}
