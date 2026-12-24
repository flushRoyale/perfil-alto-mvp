// /p/panel (DESIGN §27.5): the simulated portfolio view for risk managers. Aggregates and the synthetic loan list only;
// it reads no borrower data (the book is generated in memory), so it records no data access.
import type { ModuleContext, RouteBuilder } from '../../../contracts/module.ts';
import { ROUTES } from '../../../contracts/routes.ts';
import { renderPage } from '../../../platform/http/views.tsx';
import { LayoutPartner, Money } from '../../../platform/ui/index.ts';
import { COPY_ES } from '../copy.es.ts';
import { pctText } from '../underwriting/text.ts';
import { buildBook } from './book.ts';

const B = COPY_ES.book;
const dscr = (m: number | null): string => (m === null ? '—' : (m / 1000).toFixed(2).replace('.', ','));
const BUSINESS: Readonly<Record<string, string>> = { abarrotes: 'Abarrotes', comida_preparada: 'Comida preparada', ropa_textiles: 'Ropa y textiles',
  verduras_frutas: 'Verduras y frutas', carne_pollo: 'Carne y pollo', servicios: 'Servicios', artesania: 'Artesanía', otro: 'Otro' };

export function portfolioRoutes(r: RouteBuilder, _ctx: ModuleContext): void {
  r.get(ROUTES.partner.dashboard, { guard: 'org', permission: 'portal.dashboard.view' }, async (c) => {
    const book = buildBook();
    return renderPage(c, (
      <LayoutPartner c={c} title={B.title}>
        <h1>{B.title}</h1>
        <p class="hint">{B.note} {B.internal}</p>
        <div class="kpis">
          <div class="kpi"><span>{B.loans}</span><strong>{book.totals.loans}</strong></div>
          <div class="kpi"><span>{B.ead}</span><strong><Money centavos={book.totals.eadCentavos} /></strong></div>
          <div class="kpi"><span>{B.el}</span><strong><Money centavos={book.totals.elCentavos} /></strong></div>
          <div class="kpi"><span>{B.el} ({B.elShare})</span><strong>{pctText(book.totals.elBps, 'es')}</strong></div>
        </div>
        <h2>{B.byTier}</h2>
        <table class="table figures tiers">
          <thead><tr><th>{B.tier}</th><th>{B.loans}</th><th>{B.ead}</th><th>{B.avgDscr}</th><th>{B.pd}</th><th>{B.el}</th></tr></thead>
          <tbody>{book.tiers.map((t) => (
            <tr><td>{B.tiers[t.tier]}</td><td>{t.loans}</td><td><Money centavos={t.eadCentavos} /></td><td>{dscr(t.avgDscrMilli)}</td>
              <td>{pctText(t.pdBps, 'es')}</td><td><Money centavos={t.elCentavos} /></td></tr>
          ))}</tbody>
        </table>
        <h2>{B.assumptions}</h2>
        <ul class="list">{[B.a1, B.a2, B.a3, B.a4, B.a5].map((x) => <li>{x}</li>)}</ul>
        <h2>{B.all}</h2>
        <div class="table-wrap"><table class="table figures book">
          <thead><tr><th>{B.ref}</th><th>{B.business}</th><th>{B.balance}</th><th>{B.term}</th><th>DSCR</th><th>{B.guarantee}</th><th>{B.tier}</th><th>{B.el}</th></tr></thead>
          <tbody>{book.loans.map((l) => (
            <tr><td>{l.loanRef}</td><td>{BUSINESS[l.business] ?? l.business}</td><td><Money centavos={l.eadCentavos} /></td><td>{l.monthsLeft}</td>
              <td>{dscr(l.dscrMilli)}</td><td>{l.secured ? B.yes : B.no}</td><td>{B.tiers[l.tier]}</td><td><Money centavos={l.elCentavos} /></td></tr>
          ))}</tbody>
        </table></div>
      </LayoutPartner>
    ));
  });
}
