// The credit memo PDF (DESIGN §27.4), English: (1) summary and recommendation, (2) borrower profile and the 5 Cs,
// (3) financial spread with the assumptions, (4) ratios against policy, terms, stress test, collateral, seasonality and
// payment history, (5) the consent record and the access log of this application. Pure: data in, bytes out.
import type { BusinessType } from '../../../contracts/vocab.ts';
import { formatDateEs, formatTimeEs } from '../../../platform/i18n/es.ts';
import type { Analysis } from '../underwriting/engine.ts';
import type { CreditPolicy } from '../underwriting/policy.ts';
import { assumptionText, monthEn, ratioThreshold, ratioValue } from '../underwriting/text.ts';
import type { MemoEvidence } from './evidence.ts';
import { MemoPdf } from './pdf.ts';
import { EN, bs, pct, x2 } from './text.en.ts';

export interface MemoData {
  applicationRef: string; lenderName: string; branchName: string | null; preparedBy: string; generatedAt: Date;
  identity: { fullName: string; ci: string; verifiedAt: string } | null;
  business: { type: BusinessType; yearsOperating: number | null; gremio: string | null } | null;
  household: { size: number; housingMode: string } | null;
  analysis: Analysis; policy: CreditPolicy; evidence: MemoEvidence | null;
}

const when = (d: Date): string => `${formatDateEs(d)} ${formatTimeEs(d)}`;

/** The text of the 5 Cs, from the analysis only (no free text from the borrower other than asset descriptions). */
export function fiveCs(d: MemoData): readonly (readonly [string, string])[] {
  const a = d.analysis;
  const h = a.history;
  const character = [
    d.identity ? `Identity verified by Perfil Alto's identity check on ${formatDateEs(new Date(d.identity.verifiedAt))}.` : 'Identity not verified.',
    d.business ? `${EN.business[d.business.type]}${d.business.yearsOperating !== null ? `, ${d.business.yearsOperating} years in business` : ''}${d.business.gremio ? `, member of ${d.business.gremio}` : ''}.` : '',
    h.reports > 0 ? `With Banco A: ${h.loans} previous loan(s), ${h.reports} installments reported, ${h.onTime} on time, worst delay ${h.maxDaysLate} days.` : 'No previous loan with Banco A.',
  ].filter(Boolean).join(' ');
  const capacity = a.normal.freeCashCentavos === null
    ? `Normal monthly sales ${bs(a.normal.salesCentavos)}; household expenses were not declared, so repayment capacity cannot be assessed.`
    : `Normal monthly sales ${bs(a.normal.salesCentavos)} (median of 6 months). After business costs (${pct(a.normal.costRatioBps)} of sales), household expenses (${bs(a.normal.householdCentavos)}) and existing debt service (${bs(a.normal.debtServiceCentavos)}), free cash flow before the new loan is ${bs(a.normal.freeCashCentavos)} a month. With the proposed installment of ${bs(a.terms.installmentCentavos)}, DSCR is ${x2(ratio(a, 'DSCR'))} (policy >= ${x2(d.policy.minDscrMilli)}) and debt service takes ${ratio(a, 'DTI') === null ? 'n/a' : pct(ratio(a, 'DTI') as number)} of sales.`;
  const capital = `Declared business assets ${bs(a.balanceSheet.totalAssetsCentavos)} against declared debts ${bs(a.balanceSheet.totalLiabilitiesCentavos)}: equity ${bs(a.balanceSheet.equityCentavos)}. Savings are never shared by Perfil Alto and are not counted.`;
  const collateral = a.collateral.items.length
    ? `${a.collateral.items.map((x) => `${EN.assets[x.kind]} (${x.description}, ${bs(x.valueCentavos)})`).join('; ')}: liquidation value ${bs(a.collateral.liquidationCentavos)}, ${pct(a.collateral.coverageBps, 0)} of the proposed amount. ${a.collateral.coverageBps < 10_000 ? 'The loan relies mainly on cash flow.' : ''}`
    : 'No eligible collateral declared; the loan relies on cash flow.';
  const s = a.seasonality;
  const conditions = [
    d.business ? `${EN.business[d.business.type]} in El Alto.` : '',
    s.shockDropBps !== null ? `Sales fell ${pct(s.shockDropBps, 0)} during the May-June 2026 blockades (shown, excluded from the normal month).` : '',
    s.best && s.worst ? `Seasonality: best month ${monthEn(s.best.month)} (${s.best.deviationBps >= 0 ? '+' : ''}${pct(s.best.deviationBps)}), weakest ${monthEn(s.worst.month)} (${pct(s.worst.deviationBps)}) against the average.` : '',
    `Revenue volatility (CV) ${x3(ratio(a, 'CV'))} (policy <= ${x3(d.policy.maxCvMilli)}).`,
  ].filter(Boolean).join(' ');
  return [['Character', character], ['Capacity', capacity], ['Capital', capital], ['Collateral', collateral], ['Conditions', conditions]];
}
const ratio = (a: Analysis, code: string): number | null => a.ratios.find((r) => r.code === code)?.value ?? null;
const x3 = (milli: number | null): string => (milli === null ? 'n/a' : (milli / 1000).toFixed(3));

export function recommendationLines(d: MemoData): string[] {
  const a = d.analysis;
  const r = a.recommendation;
  const lines = [`Recommendation: ${EN.recs[r.code]}`];
  if (r.amountCentavos !== null) {
    lines.push(`${bs(r.amountCentavos)} over ${a.terms.termMonths} months at ${pct(a.terms.annualRatePpm / 100)} a year`
      + (r.code === 'approve' ? ` - installment ${bs(a.terms.installmentCentavos)} a month` : ` (proposed: ${bs(a.terms.amountCentavos)}; capacity limit at policy)`));
  }
  if (r.code === 'request_info' && a.missing.length) lines.push(`Missing: ${a.missing.map((m) => EN.missing[m]).join(', ')}`);
  lines.push(`Suggested reason code: ${r.suggestedReasonCode} (${EN.reasonLabels[r.suggestedReasonCode] ?? ''})`);
  return lines;
}

export async function renderMemo(d: MemoData): Promise<Uint8Array> {
  const a = d.analysis;
  const pdf = await MemoPdf.create({ header: `${d.lenderName} - ${EN.title} - ${d.applicationRef}`, footer: EN.footer },
    { title: `${EN.title} ${d.applicationRef}`, subject: EN.subtitle, createdAt: d.generatedAt });

  // 1 ── summary
  pdf.title(EN.title);
  pdf.paragraph(EN.subtitle, { muted: true });
  pdf.space(6);
  pdf.keyValues([
    ['Applicant', d.identity ? `${d.identity.fullName} (CI ${d.identity.ci})` : 'n/a'],
    ['Application', d.applicationRef],
    ['Branch', d.branchName ?? 'n/a'],
    ['Prepared by', `${d.preparedBy} on ${when(d.generatedAt)} (La Paz time)`],
    ['Policy', d.policy.version],
  ]);
  pdf.space(4);
  pdf.callout(recommendationLines(d));
  pdf.heading('Key figures (normal month)');
  pdf.table([{ title: 'Figure', width: 3 }, { title: 'Value', width: 1.4, align: 'right' }, { title: 'Policy', width: 1.2, align: 'right' }, { title: 'Result', width: 1, align: 'right' }], [
    ['Normal monthly sales (verified)', bs(a.normal.salesCentavos), '', ''],
    ['Net business income', bs(a.normal.netBusinessCentavos), '', ''],
    ['Free cash flow before the new loan', bs(a.normal.freeCashCentavos), '', ''],
    ...a.ratios.filter((r) => ['DSCR', 'STRESS_DSCR', 'DTI', 'CV', 'PAYMENT_HISTORY'].includes(r.code))
      .map((r) => [EN.ratios[r.code], ratioValue(r, 'en'), ratioThreshold(r, 'en'), r.status === 'pass' ? 'Pass' : r.status === 'fail' ? 'FAIL' : 'n/a']),
  ], { size: 9 });
  pdf.heading('About this memo');
  pdf.paragraph(EN.notice, { size: 8.5, muted: true });

  // 2 ── profile and the 5 Cs
  pdf.newPage();
  pdf.title('Borrower profile and the 5 Cs');
  pdf.keyValues([
    ['Business', d.business ? `${EN.business[d.business.type]}${d.business.yearsOperating !== null ? `, ${d.business.yearsOperating} years` : ''}` : 'n/a'],
    ['Association', d.business?.gremio ?? 'none declared'],
    ['Household', d.household ? `${d.household.size} people, ${EN.housing[d.household.housingMode] ?? d.household.housingMode}` : 'not declared'],
    ['Data shared (consent)', d.evidence ? d.evidence.consent.scopes.map((s) => EN.scopes[s] ?? s).join('; ') : 'n/a'],
  ]);
  for (const [c, text] of fiveCs(d)) { pdf.heading(c); pdf.paragraph(text); }

  // 3 ── financial spread
  pdf.newPage();
  pdf.title('Financial spread');
  pdf.heading('Income statement and cash flow (monthly, Bs)');
  const money = (c: number | null) => (c === null ? 'n/a' : bs(c).replace('Bs ', ''));
  const rows = a.statements.map((m) => [`${monthEn(m.month)}${m.shock ? ' *' : ''}`, money(m.salesCentavos), money(m.costsCentavos), money(m.netBusinessCentavos),
    money(m.householdCentavos), money(m.debtServiceCentavos), money(m.freeCashCentavos), money(m.installmentCentavos), money(m.netCashCentavos)]);
  const n = a.normal;
  rows.push(['Normal month', money(n.salesCentavos), money(n.costsCentavos), money(n.netBusinessCentavos), money(n.householdCentavos), money(n.debtServiceCentavos),
    money(n.freeCashCentavos), money(a.terms.installmentCentavos), money(n.freeCashCentavos === null ? null : n.freeCashCentavos - a.terms.installmentCentavos)]);
  pdf.table([{ title: 'Month', width: 1.25 }, { title: 'Sales', width: 1, align: 'right' }, { title: 'Costs', width: 1, align: 'right' },
    { title: 'Net business', width: 1.1, align: 'right' }, { title: 'Household', width: 1.05, align: 'right' }, { title: 'Debt service', width: 1.05, align: 'right' },
    { title: 'Free cash', width: 1, align: 'right' }, { title: 'New inst.', width: 0.95, align: 'right' }, { title: 'Net cash', width: 1, align: 'right' }],
  rows, { size: 7.8, boldRows: new Set([rows.length - 1]), mutedRows: new Set(a.statements.map((m, i) => (m.shock ? i : -1)).filter((i) => i >= 0)) });
  pdf.paragraph('* Blockade month (registered shock period): shown, excluded from the normal month. Costs follow sales month by month.', { size: 7.5, muted: true });
  pdf.heading('Balance sheet (simple, as declared)');
  pdf.table([{ title: 'Item', width: 4 }, { title: 'Bs', width: 1.2, align: 'right' }], [
    ...a.balanceSheet.assets.map((x) => [`Asset - ${EN.assets[x.kind]}: ${x.description}`, money(x.valueCentavos)]),
    ['Total assets', money(a.balanceSheet.totalAssetsCentavos)],
    ...a.balanceSheet.liabilities.map((x) => [`Debt - ${EN.debts[x.kind]}${x.basis === 'estimated' ? ' (estimated)' : x.basis === 'none' ? ' (no balance)' : ''}`, money(x.balanceCentavos)]),
    ['Total debts', money(a.balanceSheet.totalLiabilitiesCentavos)],
    ['Equity', money(a.balanceSheet.equityCentavos)],
  ], { size: 8.5, boldRows: new Set([a.balanceSheet.assets.length, a.balanceSheet.assets.length + a.balanceSheet.liabilities.length + 1, a.balanceSheet.assets.length + a.balanceSheet.liabilities.length + 2]) });
  pdf.heading('Assumptions');
  for (const x of a.assumptions) pdf.bullet(assumptionText(x, 'en'), 8.5);

  // 4 ── ratios, terms, stress, collateral, seasonality, history
  pdf.newPage();
  pdf.title('Analysis against policy');
  pdf.table([{ title: 'Indicator', width: 3 }, { title: 'Value', width: 1, align: 'right' }, { title: 'Policy', width: 1, align: 'right' }, { title: 'Result', width: 0.9, align: 'right' }],
    a.ratios.map((r) => [EN.ratios[r.code], ratioValue(r, 'en'), ratioThreshold(r, 'en'), r.status === 'pass' ? 'Pass' : r.status === 'fail' ? 'FAIL' : 'n/a']), { size: 9 });
  pdf.heading('Proposed terms');
  pdf.keyValues([
    ['Amount / term / rate', `${bs(a.terms.amountCentavos)} / ${a.terms.termMonths} months / ${pct(a.terms.annualRatePpm / 100)} a year`],
    ['Monthly installment (annuity)', `${bs(a.terms.installmentCentavos)} - total repaid ${bs(a.terms.totalRepaidCentavos)}`],
    ['Maximum installment at policy', bs(a.capacity.maxInstallmentCentavos)],
    ['Maximum amount, same term and rate', bs(a.capacity.maxAmountCentavos)],
  ]);
  pdf.heading(`Stress test: sales -${pct(a.stress.dropBps, 0)}`);
  pdf.table([{ title: '', width: 3 }, { title: 'Normal', width: 1.2, align: 'right' }, { title: 'Stressed', width: 1.2, align: 'right' }], [
    ['Sales', bs(a.normal.salesCentavos), bs(a.stress.salesCentavos)],
    ['Net business income', bs(a.normal.netBusinessCentavos), bs(a.stress.netBusinessCentavos)],
    ['Free cash flow before the new loan', bs(a.normal.freeCashCentavos), bs(a.stress.freeCashCentavos)],
    ['DSCR', x2(ratio(a, 'DSCR')), x2(a.stress.dscrMilli)],
  ], { size: 9 });
  pdf.heading('Collateral');
  if (a.collateral.items.length) {
    pdf.table([{ title: 'Asset', width: 3 }, { title: 'Declared value', width: 1.2, align: 'right' }, { title: 'Liquidation value', width: 1.3, align: 'right' }],
      [...a.collateral.items.map((x) => [`${EN.assets[x.kind]}: ${x.description}`, bs(x.valueCentavos), bs(x.liquidationCentavos)]),
        ['Coverage of the proposed amount', '', pct(a.collateral.coverageBps, 0)]], { size: 9 });
  } else pdf.paragraph('No eligible collateral declared (inventory is not taken as collateral).');
  pdf.heading('Seasonality and shocks');
  pdf.paragraph(fiveCs(d)[4]?.[1] ?? '');
  pdf.heading('Payment history with Banco A (core-banking records)');
  pdf.paragraph(a.history.reports ? `${a.history.reports} installments reported (last period ${a.history.lastPeriod ?? 'n/a'}): ${a.history.onTime} on time, ${a.history.late} late, ${a.history.missed} missed; worst delay ${a.history.maxDaysLate} days.` : 'No previous loan with Banco A.');

  // 5 ── consent record and access log
  pdf.newPage();
  pdf.title('Consent record and access log');
  const e = d.evidence;
  if (e) {
    pdf.keyValues([
      ['Purpose', `Loan evaluation for application ${e.consent.applicationRef ?? d.applicationRef} (ledger text: "${e.consent.purposeText}")`],
      ['Granted', `${when(e.consent.occurredAt)} with ${e.consent.method === 'pin+otp' ? 'PIN + one-time code on the applicant\'s own phone' : (e.consent.method ?? 'n/a')}`],
      ['Valid until', e.consent.expiresAt ? when(e.consent.expiresAt) : 'n/a'],
      ['Data covered', e.consent.scopes.map((s) => EN.scopes[s] ?? s).join('; ')],
      ['Consent text version', e.consent.textVersion],
      ['Consent ledger entry', `#${e.consent.seq} - record hash ${e.consent.recordHashHex.slice(0, 32)}...`],
      ['Signed receipt', e.consent.receiptCode ? `${e.consent.receiptCode} (Ed25519 key ${e.consent.receiptKeyId ?? ''})` : 'n/a'],
    ]);
    pdf.heading('Access log of this application (Banco A)');
    pdf.table([{ title: 'Entry', width: 0.7 }, { title: 'Date and time', width: 1.3 }, { title: 'Who', width: 2.4 }, { title: 'What', width: 2 }, { title: 'Record hash', width: 1.3 }],
      e.accesses.map((x) => [`#${x.seq}`, when(x.at), x.actor, EN.actions[x.action] ?? x.action, `${x.recordHashHex.slice(0, 12)}...`]), { size: 8 });
    pdf.paragraph('Each line is an entry of Perfil Alto\'s hash-chained, append-only audit log (signed daily checkpoints). The applicant sees the same entries, in Spanish, under "Quien vio mis datos", and can revoke this consent at any time with their PIN; from then on Banco A can no longer open the application. The chain can be verified with npm run audit:verify.', { size: 8.5, muted: true });
  } else pdf.paragraph('Consent record not available.');

  return pdf.finish();
}
