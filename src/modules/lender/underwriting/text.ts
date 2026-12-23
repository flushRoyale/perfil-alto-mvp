// Human text for the engine's codes: Spanish for the portal dashboard, English for the credit memo (DESIGN §27.6).
import type { Assumption } from './assumptions.ts';
import type { RatioResult } from './engine.ts';

const pct = (bps: number, comma: boolean): string => {
  const s = (bps / 100).toFixed(bps % 100 === 0 ? 0 : 1);
  return `${comma ? s.replace('.', ',') : s} %`.replace(' %', comma ? ' %' : '%');
};
const milli = (m: number, comma: boolean): string => { const s = (m / 1000).toFixed(2); return comma ? s.replace('.', ',') : s; };
const milli3 = (m: number, comma: boolean): string => { const s = (m / 1000).toFixed(3); return comma ? s.replace('.', ',') : s; };

export function ratioValue(r: Pick<RatioResult, 'value' | 'unit'> & { code?: RatioResult['code'] }, lang: 'es' | 'en'): string {
  if (r.value === null) return lang === 'es' ? '—' : 'n/a';
  const comma = lang === 'es';
  if (r.unit === 'milli') return r.code === 'CV' ? milli3(r.value, comma) : milli(r.value, comma);
  if (r.unit === 'bps') return pct(r.value, comma);
  return String(r.value);
}
export function ratioThreshold(r: Pick<RatioResult, 'threshold' | 'unit' | 'comparator'> & { code?: RatioResult['code'] }, lang: 'es' | 'en'): string {
  const comma = lang === 'es';
  const v = r.unit === 'milli' ? (r.code === 'CV' ? milli3(r.threshold, comma) : milli(r.threshold, comma)) : r.unit === 'bps' ? pct(r.threshold, comma) : String(r.threshold);
  return `${r.comparator === '>=' ? '≥' : '≤'} ${v}`;
}
export const pctText = (bps: number, lang: 'es' | 'en'): string => pct(bps, lang === 'es');
export const signedPct = (bps: number, lang: 'es' | 'en'): string => `${bps >= 0 ? '+' : '−'}${pct(Math.abs(bps), lang === 'es')}`;

const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthEn = (ym: string): string => { const [y, m] = ym.split('-'); return `${MONTHS_EN[Number(m) - 1] ?? '?'} ${y}`; };

export function assumptionText(a: Assumption, lang: 'es' | 'en'): string {
  const p = a.params;
  const es = lang === 'es';
  switch (a.code) {
    case 'NORMAL_MONTH_MEDIAN': return es ? 'Mes normal: mediana de los 6 meses más nuevos fuera de un periodo de crisis registrado.'
      : 'Normal month: median of the 6 most recent months outside a registered shock period.';
    case 'SHOCK_MONTHS_EXCLUDED': return es ? `Meses de bloqueo (${String(p['months'])}): se muestran, pero no cuentan para el mes normal.`
      : `Blockade months (${String(p['months'])}) are shown but excluded from the normal month.`;
    case 'COSTS_TYPICAL_RATIO': return es ? `Costos: se usa el costo típico del rubro (${pct(Number(p['ratioBps']), true)} de las ventas), mayor que lo declarado (${pct(Number(p['declaredBps']), true)}).`
      : `Costs: the typical cost ratio for this business type (${pct(Number(p['ratioBps']), false)} of sales) is used because it is higher than declared (${pct(Number(p['declaredBps']), false)}).`;
    case 'COSTS_DECLARED': return es ? `Costos: se usa lo declarado (${pct(Number(p['declaredBps']), true)} de las ventas), mayor que el costo típico del rubro.`
      : `Costs: the declared costs (${pct(Number(p['declaredBps']), false)} of sales) are used because they exceed the typical ratio for the business type.`;
    case 'COSTS_SCALE_WITH_SALES': return es ? 'Los costos suben y bajan con las ventas, mes a mes y en la prueba de estrés.'
      : 'Costs move with sales, month by month and in the stress test.';
    case 'HOUSEHOLD_FLOORED': return es ? `Gastos del hogar por debajo de la referencia (p10) se reemplazan por la referencia: ${String(p['categories'])}.`
      : `Household items below the benchmark (p10) are replaced by the benchmark: ${String(p['categories'])}.`;
    case 'HOUSEHOLD_MISSING': return es ? 'El cliente no declaró los gastos del hogar: no se puede medir su capacidad de pago.'
      : 'Household expenses were not declared: repayment capacity cannot be assessed.';
    case 'DEBT_BALANCE_ESTIMATED': return es ? 'Saldo de créditos bancarios estimado como cuota × cuotas que faltan (incluye intereses).'
      : 'Bank loan balances estimated as monthly payment × installments left (interest included).';
    case 'PASANAKU_NOT_LIABILITY': return es ? 'Un pasanaku antes de recibir el turno es un aporte, no una deuda: va al flujo, no al balance.'
      : 'A rotating savings group (pasanaku) before the borrower\'s turn is a contribution, not a debt: it is in the cash flow, not the balance sheet.';
    case 'SAVINGS_NOT_SHARED': return es ? 'Perfil Alto nunca comparte ahorros con entidades: el balance no incluye efectivo.'
      : 'Perfil Alto never shares savings balances with lenders: cash is excluded from the balance sheet.';
    case 'ANNUITY_INSTALLMENT': return es ? `Cuota fija (sistema francés), tasa mensual = anual / 12, ${String(p['termMonths'])} meses.`
      : `Level installment (French annuity), monthly rate = annual rate / 12, ${String(p['termMonths'])} months.`;
    case 'STRESS_SALES_DROP': return es ? `Prueba de estrés: ventas −${pct(Number(p['dropBps']), true)}.` : `Stress test: sales −${pct(Number(p['dropBps']), false)}.`;
    case 'COLLATERAL_HAIRCUTS': return es ? 'Valor de remate de garantías: vehículo 50 %, equipo 30 %, mercadería 0 %.'
      : 'Collateral liquidation value kept: vehicle 50%, equipment 30%, inventory 0%.';
    case 'NO_LENDER_HISTORY': return es ? 'Sin créditos anteriores con Banco A: el historial de pagos no se evalúa.'
      : 'No previous loan with Banco A: payment history is not assessed.';
  }
}
