// Foundation public routes of the web listener (§10.1, §10.10, §7.4): /offline, /manifest.webmanifest, /sw.js,
// /static/*, /.well-known/perfilalto-ledger-keys.json and /.well-known/perfilalto-checkpoints/<plane>/<ledger>/<date>.json
// (hashes only: external witnesses fetch them daily). Partner, console and devtools serve /static/* too.
import type { Kms } from '../../contracts/adapters.ts';
import { AppError } from '../../contracts/errors.ts';
import type { RouteBuilder } from '../../contracts/module.ts';
import type { Db } from '../../contracts/platform.ts';
import { ROUTES } from '../../contracts/routes.ts';
import type { PlaneName } from '../db/db.ts';
import type { HttpApp } from '../http/app.ts';
import { renderPage } from '../http/views.tsx';
import { localized } from '../i18n/index.ts';
import { listCheckpoints, publishedCheckpoint } from '../ledger/archive.ts';
import { LayoutPublic } from '../ui/layouts.tsx';
import { serveStatic } from './static.ts';
import { renderServiceWorker, webManifest } from './sw.ts';

export const OFFLINE_COPY_ES = {
  title: 'Sin conexión',
  body: 'Tus datos están guardados en Perfil Alto, no en este teléfono. Vuelve a intentar cuando tengas señal.',
  retry: 'Reintentar',
} as const;
const OFFLINE_COPY = localized(OFFLINE_COPY_ES, {
  title: 'No connection',
  body: 'Your data is stored in Perfil Alto, not on this phone. Try again when you have signal.',
  retry: 'Try again',
});

export interface LedgerPlane { name: PlaneName; db: Db; kms: Pick<Kms, 'publicJwks'> }

export function registerWebFoundationRoutes(r: RouteBuilder, o: { rootDir: string; ledgerPlanes: () => readonly LedgerPlane[] }): void {
  r.get(ROUTES.web.offline, { guard: 'public' }, async (c) => renderPage(c, (
    <LayoutPublic c={c} title={OFFLINE_COPY.title} bare>
      <section class="status-page offline">
        <h1>{OFFLINE_COPY.title}.</h1>
        <p>{OFFLINE_COPY.body}</p>
        <p><a class="button" href={ROUTES.web.sHome.path}>{OFFLINE_COPY.retry}</a></p>
      </section>
    </LayoutPublic>)));

  r.get(ROUTES.web.manifest, { guard: 'public' }, async (c) => new Response(JSON.stringify(webManifest(o.rootDir)), {
    status: 200, headers: { 'content-type': 'application/manifest+json', 'cache-control': 'no-cache' },
  }));

  r.get(ROUTES.web.sw, { guard: 'public' }, async () => new Response(renderServiceWorker(o.rootDir), {
    status: 200, headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', 'service-worker-allowed': '/' },
  }));

  const statics = serveStatic(o.rootDir);
  // module files (/static/m/<key>/…) are served by each module's r.static() registrar
  r.get(ROUTES.web.static, { guard: 'public' }, async (c, next) => { if (c.req.path.startsWith('/static/m/')) return next(); return statics(c); });

  r.get(ROUTES.web.ledgerKeys, { guard: 'public' }, async () => {
    const keys = o.ledgerPlanes().flatMap((p) => p.kms.publicJwks().keys.filter((k) => k.kid.includes('-ledger-')));
    return new Response(JSON.stringify({ keys }), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' } });
  });

  r.get(ROUTES.web.checkpoints, { guard: 'public' }, async (c) => {
    const planeParam = c.req.param('plane') ?? '';
    const ledger = c.req.param('ledger') ?? '';
    const m = /^(\d{4}-\d{2}-\d{2})\.json$/.exec(c.req.param('date') ?? '');
    const plane = o.ledgerPlanes().find((p) => p.name.toLowerCase() === planeParam.toLowerCase());
    if (!plane || !m || (ledger !== 'audit' && ledger !== 'consent') || (plane.name === 'control' && ledger === 'consent')) {
      throw new AppError('not_found', 404, 'err.not_found');
    }
    const all = await listCheckpoints(plane.db, plane.name, ledger, 'ledger.publish');
    const cp = all.find((x) => x.periodDate === m[1]);
    if (!cp) throw new AppError('not_found', 404, 'err.not_found');
    return new Response(JSON.stringify(publishedCheckpoint(cp)), { status: 200, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' } });
  });
}

/** /static/* on the partner, console and devtools listeners (their pages use the same app.css and sprite). */
export function registerOrgStatic(h: HttpApp, rootDir: string): void {
  h.inventory.add({ app: h.kind, method: 'GET', path: '/static/*', owner: 'foundation', guard: 'static' });
  const statics = serveStatic(rootDir);
  h.app.get('/static/*', async (c, next) => { if (c.req.path.startsWith('/static/m/')) return next(); return statics(c); });
}
