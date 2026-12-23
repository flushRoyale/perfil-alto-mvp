// Underwriting assumptions (DESIGN §27.3), synthetic placeholders a real lender would calibrate. Each one used by an
// analysis is listed in its `assumptions` (codes + integer params), and printed on the dashboard and in the memo.
import type { BusinessType } from '../../../contracts/vocab.ts';

/** Typical cost of sales + operating costs as a share of sales, by business type (basis points). */
export const TYPICAL_COST_RATIO_BPS: Readonly<Record<BusinessType, number>> = {
  abarrotes: 8000, comida_preparada: 5500, ropa_textiles: 6000, verduras_frutas: 6500, carne_pollo: 7500, servicios: 3500, artesania: 5000, otro: 6000,
};

/** Liquidation haircut of business assets offered as collateral (basis points kept). Inventory is not taken as collateral. */
export const COLLATERAL_KEEP_BPS: Readonly<Record<'inventory' | 'equipment' | 'vehicle' | 'other', number>> = {
  vehicle: 5000, equipment: 3000, inventory: 0, other: 0,
};

export type AssumptionCode =
  | 'NORMAL_MONTH_MEDIAN'          // normal month = median of the newest 6 months outside a registered shock period
  | 'SHOCK_MONTHS_EXCLUDED'        // { months } blockade months shown but excluded from the normal month
  | 'COSTS_TYPICAL_RATIO'          // { ratioBps, declaredBps } typical cost ratio used because it is higher than declared
  | 'COSTS_DECLARED'               // { declaredBps } declared costs used (higher than the typical ratio)
  | 'COSTS_SCALE_WITH_SALES'       // costs move with sales month by month and in the stress test
  | 'HOUSEHOLD_FLOORED'            // { categories } household items below the benchmark p10 replaced by the p10
  | 'HOUSEHOLD_MISSING'            // household expenses not declared: capacity cannot be assessed
  | 'DEBT_BALANCE_ESTIMATED'       // bank loan balance = monthly payment × installments left (includes interest)
  | 'PASANAKU_NOT_LIABILITY'       // a rotating savings group before the borrower's turn is a contribution, not a debt
  | 'SAVINGS_NOT_SHARED'           // savings are never shared with lenders: cash is excluded from the balance sheet
  | 'ANNUITY_INSTALLMENT'          // { annualRatePpm, termMonths } French annuity, monthly rate = annual / 12
  | 'STRESS_SALES_DROP'            // { dropBps } stress scenario
  | 'COLLATERAL_HAIRCUTS'          // liquidation value kept: vehicle 50 %, equipment 30 %, inventory 0 %
  | 'NO_LENDER_HISTORY';           // no previous loan with this lender: payment history is not assessed

export interface Assumption { code: AssumptionCode; params: Readonly<Record<string, number | string>> }
