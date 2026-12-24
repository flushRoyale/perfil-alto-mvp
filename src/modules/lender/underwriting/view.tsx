// Underwriting dashboard (DESIGN §27.4), Spanish, on the applicant page: recommendation, ratios vs policy, proposed terms
// (GET form: nothing is stored), stress test, statements, balance sheet, collateral, seasonality, payment history and the
// assumptions. No script, no inline style (CSP).
import type { Child } from 'hono/jsx';
import { DECISION_REASONS } from '../../../contracts/vocab.ts';
import { currentLang, formatMonth, pick } from '../../../platform/i18n/index.ts';
import { Money } from '../../../platform/ui/index.ts';
import { COPY } from '../copy.ts';
import type { Analysis } from './engine.ts';
import type { CreditPolicy } from './policy.ts';
import { EN as MEMO_EN } from '../memo/text.en.ts';
import { assumptionText, pctText, ratioThreshold, ratioValue, signedPct } from './text.ts';

const U = COPY.uw;
const MaybeMoney = (p: { c: number | null }) => (p.c === null ? <span>—</span> : <Money centavos={p.c} />);

export function UnderwritingDashboard(p: { a: Analysis; policy: CreditPolicy; formAction: string; memoHref?: string | null }): Child {
  const { a } = p;
  const rec = a.recommendation;
  const reason = DECISION_REASONS[rec.suggestedReasonCode as keyof typeof DECISION_REASONS];
  return (
    <section class="card underwriting">
      <h2>{U.title}</h2>
      <p class="hint">{U.internal}</p>

      <div class={`recommendation rec-${rec.code.replace('_', '-')}`}>
        <h3>{U.recommendation}: {U.recs[rec.code]}</h3>
        {rec.amountCentavos !== null ? <p>{U.amount}: <strong><Money centavos={rec.amountCentavos} /></strong></p> : null}
        <p>{U.suggestedCode}: <code>{rec.suggestedReasonCode}</code>{reason ? ` · ${pick(reason.labelEs, MEMO_EN.reasonLabels[rec.suggestedReasonCode] ?? rec.suggestedReasonCode)}` : ''}</p>
        {a.missing.length ? <p>{U.missing}: {a.missing.map((m) => U.missingItems[m]).join(', ')}</p> : null}
        {p.memoHref ? <p><a class="button" href={p.memoHref}>{U.memo}</a></p> : null}
      </div>

      <div class="kpis">
        <div class="kpi"><span>{U.installment}</span><strong><Money centavos={a.terms.installmentCentavos} /></strong></div>
        <div class="kpi"><span>{U.ratioNames.DSCR}</span><strong>{ratioValue(a.ratios.find((r) => r.code === 'DSCR') ?? { value: null, unit: 'milli' }, currentLang())}</strong></div>
        <div class="kpi"><span>{U.freeCash}</span><strong><MaybeMoney c={a.normal.freeCashCentavos} /></strong></div>
        <div class="kpi"><span>{U.maxAmount}</span><strong><Money centavos={a.capacity.maxAmountCentavos} /></strong></div>
      </div>

      <h3>{U.ratios}</h3>
      <table class="table figures ratios">
        <thead><tr><th>{U.indicator}</th><th>{U.value}</th><th>{U.policy}</th><th>{U.result}</th></tr></thead>
        <tbody>{a.ratios.map((r) => (
          <tr class={`ratio-${r.status}`}><td>{U.ratioNames[r.code]}</td><td>{ratioValue(r, currentLang())}</td><td>{ratioThreshold(r, currentLang())}</td>
            <td>{r.status === 'pass' ? `✓ ${U.pass}` : r.status === 'fail' ? `✗ ${U.fail}` : `— ${U.na}`}</td></tr>
        ))}</tbody>
      </table>
      <p class="hint">{p.policy.version}</p>

      <h3>{U.terms}</h3>
      <form method="get" action={p.formAction} class="terms">
        <div class="field"><label for="monto">{U.termsAmount}</label>
          <input id="monto" name="monto" inputmode="numeric" pattern="[0-9]{3,6}" value={String(Math.round(a.terms.amountCentavos / 100))} /></div>
        <div class="field"><label for="plazo">{U.termsTerm}</label>
          <input id="plazo" name="plazo" inputmode="numeric" pattern="[0-9]{1,2}" value={String(a.terms.termMonths)} /></div>
        <div class="field"><label for="tasa">{U.termsRate}</label>
          <input id="tasa" name="tasa" inputmode="decimal" pattern="[0-9]{1,2}(\.[0-9]{1,2})?" value={String(a.terms.annualRatePpm / 10_000)} /></div>
        <button type="submit" class="secondary">{U.recalc}</button>
      </form>
      <p>{U.installment}: <strong><Money centavos={a.terms.installmentCentavos} /></strong> · {U.totalRepaid}: <Money centavos={a.terms.totalRepaidCentavos} /></p>
      <p>{U.maxInstallment}: <Money centavos={a.capacity.maxInstallmentCentavos} /> · {U.maxAmount}: <Money centavos={a.capacity.maxAmountCentavos} /></p>

      <h3>{U.normal}</h3>
      <p class="hint">{U.normalHint}</p>
      <table class="table figures normal"><tbody>
        <tr><td>{U.sales}</td><td><Money centavos={a.normal.salesCentavos} /></td></tr>
        <tr><td>{U.costs} ({pctText(a.normal.costRatioBps, currentLang())})</td><td><Money centavos={a.normal.costsCentavos} /></td></tr>
        <tr><td>{U.netBusiness}</td><td><Money centavos={a.normal.netBusinessCentavos} /></td></tr>
        <tr><td>{U.household}</td><td><MaybeMoney c={a.normal.householdCentavos} /></td></tr>
        <tr><td>{U.debts}</td><td><Money centavos={a.normal.debtServiceCentavos} /></td></tr>
        <tr><td><strong>{U.freeCash}</strong></td><td><strong><MaybeMoney c={a.normal.freeCashCentavos} /></strong></td></tr>
      </tbody></table>

      <h3>{U.stress}</h3>
      <p>{U.stressText} {pctText(a.stress.dropBps, currentLang())}: {U.sales} <Money centavos={a.stress.salesCentavos} /> · {U.freeCash} <MaybeMoney c={a.stress.freeCashCentavos} />
        {' '}· DSCR {a.stress.dscrMilli === null ? '—' : pick((a.stress.dscrMilli / 1000).toFixed(2).replace('.', ','), (a.stress.dscrMilli / 1000).toFixed(2))}</p>

      <h3>{U.statements}</h3>
      <div class="table-wrap"><table class="table figures statements">
        <thead><tr><th>{U.month}</th><th>{U.sales}</th><th>{U.costs}</th><th>{U.netBusiness}</th><th>{U.household}</th><th>{U.debts}</th><th>{U.freeCash}</th><th>{U.netCash}</th></tr></thead>
        <tbody>{a.statements.map((m) => (
          <tr class={m.shock ? 'shock' : ''}><td>{formatMonth(m.month)}{m.shock ? ` (${U.shock})` : ''}</td><td><Money centavos={m.salesCentavos} /></td>
            <td><Money centavos={m.costsCentavos} /></td><td><Money centavos={m.netBusinessCentavos} /></td><td><MaybeMoney c={m.householdCentavos} /></td>
            <td><Money centavos={m.debtServiceCentavos} /></td><td><MaybeMoney c={m.freeCashCentavos} /></td><td><MaybeMoney c={m.netCashCentavos} /></td></tr>
        ))}</tbody>
      </table></div>

      <h3>{U.balance}</h3>
      <table class="table figures balance"><tbody>
        {a.balanceSheet.assets.map((x) => <tr><td>{U.assets}: {x.description}</td><td><Money centavos={x.valueCentavos} /></td></tr>)}
        {a.balanceSheet.liabilities.map((x) => <tr><td>{U.liabilities}: {pick(COPY_KIND, COPY_KIND_EN)[x.kind] ?? x.kind}</td><td><Money centavos={x.balanceCentavos} /></td></tr>)}
        <tr><td><strong>{U.equity}</strong></td><td><strong><Money centavos={a.balanceSheet.equityCentavos} /></strong></td></tr>
      </tbody></table>
      <p class="hint">{U.savingsNote}</p>

      <h3>{U.collateral}</h3>
      {a.collateral.items.length ? (
        <p>{a.collateral.items.map((x) => x.description).join(', ')} · {U.liquidation}: <Money centavos={a.collateral.liquidationCentavos} /> · {U.coverage}: {pctText(a.collateral.coverageBps, currentLang())}</p>
      ) : <p>—</p>}

      <h3>{U.seasonality}</h3>
      <p>{a.seasonality.best ? `${U.bestMonth}: ${formatMonth(a.seasonality.best.month)} (${signedPct(a.seasonality.best.deviationBps, currentLang())})` : ''}
        {a.seasonality.worst ? ` · ${U.worstMonth}: ${formatMonth(a.seasonality.worst.month)} (${signedPct(a.seasonality.worst.deviationBps, currentLang())})` : ''}
        {a.seasonality.shockDropBps !== null ? ` · ${U.blockadeDrop}: −${pctText(a.seasonality.shockDropBps, currentLang())}` : ''}</p>

      <h3>{U.history}</h3>
      <p>{a.history.reports === 0 ? U.historyNone : `${a.history.reports} ${U.historyText}: ${a.history.onTime} · ${U.worstLate}: ${a.history.maxDaysLate}`}</p>

      <h3>{U.assumptions}</h3>
      <ul class="assumptions">{a.assumptions.map((x) => <li>{assumptionText(x, currentLang())}</li>)}</ul>
    </section>
  );
}

const COPY_KIND: Readonly<Record<string, string>> = {
  pasanaku: 'Pasanaku', supplier_credit: 'Crédito de proveedor', family_loan: 'Préstamo de familia', informal_lender: 'Prestamista', bank_loan: 'Banco o cooperativa', other: 'Otra',
};
const COPY_KIND_EN: Readonly<Record<string, string>> = {
  pasanaku: 'Pasanaku', supplier_credit: 'Supplier credit', family_loan: 'Family loan', informal_lender: 'Informal lender', bank_loan: 'Bank or credit union', other: 'Other',
};
