// Fake CeilingService (owner outputs, §20.4, §14): the §14.10 results (Juana Bs 940, Rosa Bs 470, Mario Bs 0) with
// their reasons, and `amounts()` exactly as §14.4 step 11 (integer present-value factors at scale 10^12, floored to
// Bs 100). ensureCurrent keeps one result per borrower (recomputed only the first time). Roles for read: app_borrower,
// app_lender, app_staff, app_system.
import { PERSONAS, type BorrowerPersonaKey } from '../personas.ts';
import type { Uuid } from '../primitives.ts';
import type { CeilingAmount, CeilingReason, CeilingService, CeilingView } from '../services.ts';
import { CEILING_REASONS, type CeilingReasonCode } from '../vocab.ts';
import { floorTo, sha256Hex, type FakeKernel } from './kernel.ts';

const READ = ['app_borrower', 'app_lender', 'app_staff', 'app_system'] as const;
export const MODEL_VERSION = 'ceiling-v0.1.0';
export const PARAMS_VERSION = 'bo-b-2026-10-01';
export const DEFAULT_TERMS = [6, 12, 18, 24] as const;
export const DEFAULT_RATE_PPM = 180_000;
const NOTICE = 'Esto no es un puntaje. La decisión es de la entidad.' as const;

/** ppm → decimal string ('0.18'). */
export function rateString(ppm: number): string {
  const whole = Math.floor(ppm / 1_000_000);
  const frac = String(ppm % 1_000_000).padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

/** §14.4 step 11: maximum amount for term t and annual rate R (ppm), floored to Bs 100. */
export function maxAmount(c: number, termMonths: number, ratePpm: number): number {
  if (ratePpm === 0) return floorTo(c * termMonths, 10_000);
  const S = 10n ** 12n;
  const r = (BigInt(ratePpm) * 10n ** 6n) / 12n;
  let d = S;
  let f = 0n;
  for (let i = 1; i <= termMonths; i++) { d = (d * S) / (S + r); f += d; }
  return floorTo(Number((BigInt(c) * f) / S), 10_000);
}

const reason = (code: CeilingReasonCode, impactCentavos?: number): CeilingReason => ({
  code, textEs: CEILING_REASONS[code].textEs.replace('{meses}', 'mayo y junio de 2026'), ...(impactCentavos !== undefined ? { impactCentavos } : {}),
});

const SEEDED: Partial<Record<BorrowerPersonaKey, { c: number; reasons: readonly CeilingReason[]; tiers: CeilingView['inputTiers'] }>> = {
  juana: { c: 94_000, reasons: [reason('ESCENARIO_DE_CRISIS'), reason('MESES_BLOQUEO_EXCLUIDOS'), reason('COSTOS_NEGOCIO_TIPICOS', 74_000), reason('AHORROS_AYUDAN', 5_000)],
    tiers: { income: 'verified', essentials: 'self_reported', obligations: 'self_reported', savings: 'self_reported' } },
  rosa: { c: 47_000, reasons: [reason('ESCENARIO_DE_CRISIS'), reason('MESES_BLOQUEO_EXCLUIDOS'), reason('DEUDAS_INFORMALES_ALTAS', 55_000),
    reason('INGRESOS_SIN_VERIFICAR', 49_000), reason('INGRESOS_VARIABLES', 38_000), reason('COSTOS_NO_DECLARADOS')],
    tiers: { income: 'self_reported_doc', essentials: 'self_reported', obligations: 'self_reported', savings: 'none' } },
  mario: { c: 0, reasons: [reason('ESCENARIO_DE_CRISIS'), reason('MESES_BLOQUEO_EXCLUIDOS'), reason('SIN_MARGEN'), reason('GASTOS_ALTOS'), reason('DEUDAS_ALTAS')],
    tiers: { income: 'verified', essentials: 'self_reported', obligations: 'verified', savings: 'none' } },
};

interface FakeResult { id: Uuid; c: number; reasons: readonly CeilingReason[]; tiers: CeilingView['inputTiers']; inputsHashHex: string; computedAt: Date }

export function createCeilingFake(k: FakeKernel): CeilingService & { readonly results: Map<string, FakeResult> } {
  const results = new Map<string, FakeResult>();
  if (k.seed === 'personas') {
    for (const [key, s] of Object.entries(SEEDED) as [BorrowerPersonaKey, NonNullable<(typeof SEEDED)[BorrowerPersonaKey]>][]) {
      const id = PERSONAS.borrowers[key].id;
      results.set(id, { id: k.uuid(), c: s.c, reasons: s.reasons, tiers: s.tiers, inputsHashHex: sha256Hex(`ceiling-inputs ${key}`), computedAt: k.clock.now() });
    }
  }
  const amounts = (c: number, terms: readonly number[], ratePpm: number): CeilingAmount[] =>
    terms.map((t) => ({ termMonths: t, annualRate: rateString(ratePpm), maxAmountCentavos: maxAmount(c, t, ratePpm) }));
  return {
    results,
    async ensureCurrent(borrowerId, computedFor) {
      k.enter('ceiling', 'ensureCurrent', [borrowerId, computedFor]);
      const have = results.get(borrowerId);
      if (have) return { ceilingResultId: have.id, recomputed: false };
      const r: FakeResult = { id: k.uuid(), c: 0, reasons: [reason('ESCENARIO_DE_CRISIS'), reason('DATOS_INSUFICIENTES')],
        tiers: { income: 'none', essentials: 'none', obligations: 'none', savings: 'none' }, inputsHashHex: sha256Hex(`ceiling-inputs ${borrowerId}`), computedAt: k.clock.now() };
      results.set(borrowerId, r);
      return { ceilingResultId: r.id, recomputed: true };
    },
    async read(tx, borrowerId, opts) {
      k.enter('ceiling', 'read', [borrowerId, opts], tx, READ);
      const r = results.get(borrowerId);
      if (!r) return null;
      const custom = opts && (opts.termMonths !== undefined || opts.annualRatePpm !== undefined);
      return {
        ceilingResultId: r.id, maxInstallmentCentavos: r.c,
        amounts: custom ? amounts(r.c, [opts?.termMonths ?? 12], opts?.annualRatePpm ?? DEFAULT_RATE_PPM) : amounts(r.c, DEFAULT_TERMS, DEFAULT_RATE_PPM),
        reasons: r.reasons.map((x) => ({ ...x })), inputTiers: { ...r.tiers }, modelVersion: MODEL_VERSION, paramsVersion: PARAMS_VERSION,
        inputsHashHex: r.inputsHashHex, computedAt: r.computedAt, noticeEs: NOTICE,
      };
    },
    amounts(maxInstallmentCentavos, termMonths, annualRatePpm) {
      k.enter('ceiling', 'amounts', [maxInstallmentCentavos, termMonths, annualRatePpm]);
      return amounts(maxInstallmentCentavos, termMonths, annualRatePpm);
    },
  };
}
