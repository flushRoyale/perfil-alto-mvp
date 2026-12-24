// Borrower profile pages (§10.4), read-only in the MVP: /s/perfil (summary of every section with its tier) and
// /s/perfil/ingresos (income month by month). Reads run as app_borrower (own rows only).
import type { BorrowerCtx } from '../../contracts/http.ts';
import type { ModuleContext, RouteBuilder } from '../../contracts/module.ts';
import type { Tx } from '../../contracts/platform.ts';
import { ROUTES } from '../../contracts/routes.ts';
import { renderPage } from '../../platform/http/views.tsx';
import { formatDateEs, formatMonthEs } from '../../platform/i18n/es.ts';
import { Card, LayoutBorrower, Money, TierBadge } from '../../platform/ui/index.ts';
import { COPY_ES } from './copy.es.ts';
import { readBusiness, readEssentials, readObligations, readSavings, readSummary } from './readers.ts';

const T = COPY_ES.profile;

export function profileRoutes(r: RouteBuilder, ctx: ModuleContext): void {
  const crypto = ctx.platform.crypto;
  const withBorrower = <X,>(b: BorrowerCtx, fn: (tx: Tx) => Promise<X>): Promise<X> => ctx.platform.planes.webPlane().db.withRole('app_borrower', b.claims(), fn);

  r.get(ROUTES.web.profile, { guard: 'borrower' }, async (c) => {
    const b = c.var.borrower as BorrowerCtx;
    const data = await withBorrower(b, async (tx) => ({
      summary: await readSummary(tx, crypto, b.borrowerId),
      debts: await readObligations(tx, crypto, b.borrowerId),
      essentials: await readEssentials(tx, crypto, b.borrowerId),
      business: await readBusiness(tx, crypto, b.borrowerId),
      savings: await readSavings(tx, crypto, b.borrowerId),
    }));
    const s = data.summary?.stats ?? null;
    const pulledAt = s?.months.find((m) => m.verifiedAt)?.verifiedAt ?? null;
    const essentialsTotal = data.essentials ? Object.values(data.essentials.amounts).reduce((a, x) => a + x, 0) : 0;
    return renderPage(c, (
      <LayoutBorrower c={c} title={T.title}>
        <h1>{T.title}</h1>
        <p>{T.intro}</p>
        <p class="hint">{T.legend}</p>
        <Card title={T.income} icon="qr" href={ROUTES.web.income.path} action={T.incomeSeeMonths}>
          {s ? (
            <>
              <p>{T.incomeTypical}: <strong><Money centavos={s.medianCentavos} /></strong> <TierBadge tier={s.tierMix === 'verified' ? 'verified' : 'self_reported'} /></p>
              <p class="hint">{T.incomeTypicalHint}</p>
              <p>{T.incomeBest}: {formatMonthEs(s.best.month)}, <Money centavos={s.best.centavos} /> · {T.incomeWorst}: {formatMonthEs(s.worst.month)}, <Money centavos={s.worst.centavos} /></p>
              <p>{T.variation[s.variationEs]}</p>
              {pulledAt ? <p class="hint">{T.pulledFrom} {formatDateEs(new Date(pulledAt))}</p> : null}
            </>
          ) : <p>{T.incomeNone}</p>}
        </Card>
        <Card title={T.debts} icon="people">
          {data.debts.length === 0 ? <p>{T.debtsNone}</p> : (
            <ul>{data.debts.map((o) => <li>{COPY_ES.kinds[o.kind]}: <Money centavos={o.monthlyEquivCentavos} /> {T.perMonth} <TierBadge tier={o.tier} /></li>)}</ul>
          )}
        </Card>
        <Card title={T.essentials} icon="house">
          {data.essentials ? (
            <p>{T.household}: {data.essentials.householdSize} · <Money centavos={essentialsTotal} /> {T.perMonth} <TierBadge tier="self_reported" /></p>
          ) : <p>{T.essentialsNone}</p>}
        </Card>
        <Card title={T.business} icon="store">
          {data.business ? (
            <>
              <p>{COPY_ES.business[data.business.type]}{data.business.costs ? <> · {T.costs}: <Money centavos={data.business.costs.centavos} /></> : null}</p>
              {data.business.assets.length ? (
                <ul>{data.business.assets.map((a) => <li>{COPY_ES.assetKinds[a.kind]}: {a.description}, <Money centavos={a.valueCentavos} /></li>)}</ul>
              ) : null}
            </>
          ) : null}
        </Card>
        {data.savings.length ? (
          <Card title={T.savings} icon="lock">
            <p><Money centavos={data.savings[0]?.centavos ?? 0} /> <TierBadge tier="self_reported" /></p>
            <p class="hint">{T.savingsPrivate}</p>
          </Card>
        ) : null}
        <p class="hint">{T.editSoon}</p>
      </LayoutBorrower>
    ));
  });

  r.get(ROUTES.web.income, { guard: 'borrower' }, async (c) => {
    const b = c.var.borrower as BorrowerCtx;
    const s = await withBorrower(b, (tx) => readSummary(tx, crypto, b.borrowerId));
    const months = s?.stats.months ?? [];
    return renderPage(c, (
      <LayoutBorrower c={c} title={T.monthsTitle}>
        <h1>{T.monthsTitle}</h1>
        {months.length === 0 ? <p>{T.incomeNone}</p> : (
          <table class="table figures">
            <thead><tr><th>{T.month}</th><th>{T.qrSales}</th><th>{T.level}</th></tr></thead>
            <tbody>{months.map((m) => (
              <tr><td>{formatMonthEs(m.month)}</td><td><Money centavos={m.centavos} /></td>
                <td><TierBadge tier={m.tier} evidence={m.evidence} />{m.shockPeriodCode ? ` · ${T.shockMonth}` : ''}</td></tr>
            ))}</tbody>
          </table>
        )}
        {s ? <p>{T.incomeTypical}: <strong><Money centavos={s.stats.medianCentavos} /></strong></p> : null}
        <p><a href={ROUTES.web.profile.path}>{T.back}</a></p>
      </LayoutBorrower>
    ));
  });
}
