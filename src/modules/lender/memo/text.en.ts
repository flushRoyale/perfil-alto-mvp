// English text of the credit memo (owner decision: English memo, Spanish UI; DESIGN §27.6).
import type { BusinessType, ObligationKind } from '../../../contracts/vocab.ts';
import type { RatioCode, RecommendationCode } from '../underwriting/engine.ts';

export const EN = {
  title: 'Credit Memorandum',
  subtitle: 'Banco A (synthetic) - internal credit assessment',
  footer: 'SYNTHETIC DATA - Banco A internal assessment of its own applicant - not a credit score - not for third parties',
  notice: 'This memo supports Banco A\'s credit committee. It is the lender\'s internal assessment of its own applicant, built from the data the applicant consented to share for this application and from Banco A\'s own repayment records. Perfil Alto does not compute, show or sell credit scores; nothing here is returned to other lenders. Regulatory framing pending counsel. All names, numbers and records are synthetic.',
  recs: { approve: 'Approve as proposed', approve_reduced: 'Approve a reduced amount', decline: 'Decline', request_info: 'Request more information' } as Record<RecommendationCode, string>,
  ratios: { MONTHS: 'Months of sales data', DSCR: 'Debt service coverage (DSCR)', DTI: 'Debt service / sales (DTI)', CV: 'Revenue volatility (CV)',
    STRESS_DSCR: 'DSCR with sales -20%', PAYMENT_HISTORY: 'On-time payments with Banco A', TERM: 'Term (months)' } as Record<RatioCode, string>,
  business: { abarrotes: 'Grocery store', comida_preparada: 'Prepared-food stall', ropa_textiles: 'Clothing and textiles', verduras_frutas: 'Fruit and vegetables',
    carne_pollo: 'Meat and poultry', servicios: 'Services', artesania: 'Crafts', otro: 'Other' } as Record<BusinessType, string>,
  debts: { pasanaku: 'Pasanaku (rotating savings group)', supplier_credit: 'Supplier credit', family_loan: 'Family loan', informal_lender: 'Informal lender',
    bank_loan: 'Bank loan', other: 'Other' } as Record<ObligationKind, string>,
  assets: { inventory: 'Inventory', equipment: 'Equipment', vehicle: 'Vehicle', other: 'Other' } as Record<string, string>,
  housing: { rent: 'rents', anticretico: 'anticretico (lump-sum lease)', own: 'owns the home', family: 'lives with family' } as Record<string, string>,
  scopes: { 'identity:verified': 'Identity (verified)', 'income:verified': 'QR sales, 12 months (verified by Banco A)', 'income:self_reported': 'Statement income (declared, with document)',
    'obligations:self_reported': 'Declared debts', 'obligations:verified': 'Banco A loans (verified)', 'essentials:self_reported': 'Household expenses (declared)',
    'business:self_reported': 'Business profile, costs and assets (declared)', 'ceiling:derived': 'Affordability ceiling', 'certificate:signed': 'Signed income certificate' } as Record<string, string>,
  actions: { 'lender.portal.applicant.view': 'Viewed the applicant page', 'lender.memo.download': 'Downloaded this credit memo', 'identity.lender_read': 'Read the identity' } as Record<string, string>,
  reasonLabels: { APR_STANDARD: 'Approved as requested', APR_REDUCED_AMOUNT: 'Approved for a lower amount', REJ_CAPACITY: 'Insufficient repayment capacity',
    REJ_OVER_INDEBTED: 'Over-indebted', REJ_EXTERNAL_HISTORY: 'Repayment history with the lender', NI_MORE_INCOME_MONTHS: 'More months of income needed', NI_OTHER: 'Information missing' } as Record<string, string>,
  missing: { identity: 'verified identity', income: 'sales history', household: 'household expenses', business: 'business profile' } as Record<string, string>,
} as const;

/** 'Bs 13,400' or 'Bs 916.80' (centavos only when non-zero). */
export function bs(centavos: number | null): string {
  if (centavos === null) return 'n/a';
  const neg = centavos < 0;
  const c = Math.abs(centavos);
  const whole = Math.floor(c / 100).toLocaleString('en-US');
  const cents = c % 100;
  return `${neg ? '-' : ''}Bs ${whole}${cents ? `.${String(cents).padStart(2, '0')}` : ''}`;
}
export const pct = (bps: number, digits = 1): string => `${(bps / 100).toFixed(digits)}%`;
export const x2 = (milli: number | null): string => (milli === null ? 'n/a' : (milli / 1000).toFixed(2));
