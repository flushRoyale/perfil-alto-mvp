// Selfservice pages (MVP scope, DESIGN §27.2): the public home (/), the borrower home (/s/inicio, composed from every
// module's home cards, §10.2), Mis datos (/s/mis-datos) and the access log (/s/mis-datos/accesos, §18.5) with its
// near-real-time JSON feed (/s/mis-datos/accesos/nuevos?despues=<seq>: plain-text lines, no HTML; poll.js shows the
// `message` and the page has an "Actualizar" link without JS).
import type { Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { AppEnv, BorrowerCtx } from '../../contracts/http.ts';
import type { HomeCardProvider, ModuleContext, RouteBuilder } from '../../contracts/module.ts';
import type { Tx } from '../../contracts/platform.ts';
import { ROUTES } from '../../contracts/routes.ts';
import { renderPage } from '../../platform/http/views.tsx';
import { formatDateEs, formatTimeEs } from '../../platform/i18n/es.ts';
import { Card, LayoutBorrower, LayoutPublic } from '../../platform/ui/index.ts';
import { v } from '../../platform/validation/index.ts';
import { COPY_ES } from './copy.es.ts';

const P = COPY_ES.public;
const H = COPY_ES.home;
const D = COPY_ES.myData;
const L = COPY_ES.log;

/** Every module's home cards, looked up lazily in the registry (no module imports another module's code). */
async function allHomeCards(): Promise<HomeCardProvider[]> {
  const { MODULE_MANIFESTS } = await import('../registry.ts');
  return MODULE_MANIFESTS.flatMap((m) => [...(m.homeCards ?? [])]).sort((a, b) => a.slot - b.slot || a.order - b.order);
}

export function selfserviceRoutes(r: RouteBuilder, ctx: ModuleContext): void {
  const p = ctx.platform;
  const borrowerOf = (c: Context<AppEnv>): BorrowerCtx => c.var.borrower as BorrowerCtx;
  const asBorrower = <X,>(b: BorrowerCtx, fn: (tx: Tx) => Promise<X>) => p.planes.webPlane().db.withRole('app_borrower', b.claims(), fn);

  r.get(ROUTES.web.home, { guard: 'public' }, async (c) => renderPage(c, (
    <LayoutPublic c={c} title={P.title}>
      <h1>{P.title}</h1>
      <p class="lead">{P.lead}</p>
      <ul>{P.points.map((x) => <li>{x}</li>)}</ul>
      <p><a class="button" href={ROUTES.web.login.path}>{P.login}</a></p>
      <p class="hint">{P.demo}</p>
      <p><a href={`${p.config.partnerOrigin}${ROUTES.partner.login.path}`}>{P.lenders}</a></p>
    </LayoutPublic>
  )));

  r.get(ROUTES.web.sHome, { guard: 'borrower' }, async (c) => {
    const b = borrowerOf(c);
    const cards = await allHomeCards();
    const rendered = await asBorrower(b, async (tx) => {
      const out: Child[] = [];
      for (const card of cards) {
        const v1 = await card.render({ tx, borrower: b, c, platform: p, services: ctx.services });
        if (v1) out.push(v1);
      }
      return out;
    });
    const now = p.clock.now();
    return renderPage(c, (
      <LayoutBorrower c={c} title={H.title}>
        <h1>{H.title}</h1>
        {b.device.consentCapableAt > now ? (
          <p class="notice" role="status">{H.newDevice} {formatDateEs(b.device.consentCapableAt)} {H.at} {formatTimeEs(b.device.consentCapableAt)}.</p>
        ) : null}
        {rendered}
      </LayoutBorrower>
    ));
  });

  r.get(ROUTES.web.myData, { guard: 'borrower' }, async (c) => renderPage(c, (
    <LayoutBorrower c={c} title={D.title}>
      <h1>{D.title}</h1>
      <Card title={D.permissions} icon="lock" href={ROUTES.web.consents.path} action={D.see}><p>{D.permissionsHint}</p></Card>
      <Card title={D.log} icon="shield" href={ROUTES.web.accessLog.path} action={D.see}><p>{D.logHint}</p></Card>
      <Card title={D.profile} icon="store" href={ROUTES.web.profile.path} action={D.see} />
      <p class="hint">{D.soon}</p>
    </LayoutBorrower>
  )));

  r.get(ROUTES.web.accessLog, { guard: 'borrower' }, async (c) => {
    const b = borrowerOf(c);
    const entries = await asBorrower(b, (tx) => p.accessLog.list(tx, { limit: 100 }));
    const last = entries[0]?.seq ?? 0;
    return renderPage(c, (
      <LayoutBorrower c={c} title={L.title} scripts={['/static/js/poll.js']}>
        <h1>{L.title}</h1>
        <p>{L.intro}</p>
        {entries.length === 0 ? <p>{L.none}</p> : p.accessLog.render(entries)}
        <p role="status" data-poll={`${ROUTES.web.accessLogNew.path}?despues=${last}`} data-interval="10000" data-max="1800000" data-timeout={L.refresh}>{L.watching}</p>
        <p><a href={ROUTES.web.accessLog.path}>{L.refresh}</a> · <a href={ROUTES.web.consents.path}>{COPY_ES.myData.permissions}</a></p>
        <p class="hint">{L.cancelHint}</p>
      </LayoutBorrower>
    ));
  });

  r.get(ROUTES.web.accessLogNew, { guard: 'borrower', schema: { query: v.object({ despues: v.optional(v.int({ min: 0, max: Number.MAX_SAFE_INTEGER })) }) } }, async (c) => {
    const b = borrowerOf(c);
    const after = Number(c.req.query('despues') ?? 0) || 0;
    const entries = await asBorrower(b, (tx) => p.accessLog.list(tx, { afterSeq: after, limit: 20 }));
    const items = p.accessLog.toLines(entries).map((x) => ({ seq: x.seq, day_es: x.dayEs, line_es: x.lineEs }));
    const next = items.reduce((a, x) => Math.max(a, x.seq), after);
    return c.json({ items, next, done: false, ...(items.length ? { message: `${L.newOnes} ${items[0]?.line_es ?? ''}` } : {}) });
  });
}

/** Home cards owned by selfservice (§10.2): slot 3 "Mi perfil" (completeness, through the profile service) and slot 5
 *  "Quién vio mis datos" (the newest access log line). */
export const SELFSERVICE_HOME_CARDS: readonly HomeCardProvider[] = [
  {
    id: 'selfservice.profile', slot: 3, order: 10,
    async render(ctx) {
      const c = await ctx.services.profile.getCompleteness(ctx.tx, ctx.borrower.borrowerId);
      return <Card title={H.profileTitle} icon="store" href={ROUTES.web.profile.path} action={H.profileAction}>
        <p>{c.percent >= 100 ? H.profileDone : `${H.profilePercent} ${c.percent} %.`}</p></Card>;
    },
  },
  {
    id: 'selfservice.access_log', slot: 5, order: 10,
    async render(ctx) {
      const e = await ctx.platform.accessLog.list(ctx.tx, { limit: 1 });
      const line = ctx.platform.accessLog.toLines(e)[0];
      return <Card title={H.myDataTitle} icon="shield" href={ROUTES.web.accessLog.path} action={H.myDataAction}><p>{line ? line.lineEs : H.myDataNone}</p></Card>;
    },
  },
];
