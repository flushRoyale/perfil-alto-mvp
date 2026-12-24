// renderPage / htmlOf, the StatusView body and a minimal FoundationPage shell (kept for test stand-ins only). Every
// platform and module page renders with the UI kit layouts (src/platform/ui/layouts.tsx: LayoutPublic, LayoutBorrower,
// LayoutPartner, LayoutConsole, LayoutFor): hashed app.css, synthetic banner outside pilot, scam footer, nav from
// ROUTES, scripts only by src + nonce.
import type { Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { AppEnv } from '../../contracts/http.ts';
import { currentLang, errorCodeLabel, pick, scamFooter, syntheticBanner } from '../i18n/index.ts';
import { REPO_ROOT } from '../config/load.ts';
import { assetPath } from '../pwa/static.ts';

export interface PageProps {
  title: string;
  nonce: string;
  synthetic: boolean;
  scripts?: readonly string[];
  /** Same-tab navigation without JS (meta refresh), e.g. the staff-device marker hop after an org login. */
  refreshTo?: string;
  children?: Child;
}

export function FoundationPage(p: PageProps) {
  return (
    <html lang={currentLang() === 'en' ? 'en' : 'es-BO'}>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{`${p.title} · Perfil Alto`}</title>
        {p.refreshTo ? <meta http-equiv="refresh" content={`0;url=${p.refreshTo}`} /> : null}
        <link rel="stylesheet" href={assetPath(REPO_ROOT, 'app.css')} />
        <link rel="icon" href={assetPath(REPO_ROOT, 'icons/icon.svg')} type="image/svg+xml" />
      </head>
      <body class="app-generic">
        {p.synthetic ? <p class="banner-synthetic" role="status">{syntheticBanner()}</p> : null}
        <header class="top"><span class="brand">Perfil Alto</span></header>
        <main id="main">{p.children}</main>
        <footer class="footer"><p class="scam-footer">{scamFooter()}</p></footer>
        {(p.scripts ?? []).map((src) => <script src={src.startsWith('/static/') ? assetPath(REPO_ROOT, src.slice('/static/'.length)) : src} nonce={p.nonce} defer></script>)}
      </body>
    </html>
  );
}

export function StatusView(p: { message: string; requestId?: string; homeHref?: string; homeLabel?: string }) {
  return (
    <section class="status-page">
      <h1>{p.message}</h1>
      {p.requestId ? <p class="request-code">{errorCodeLabel()} {p.requestId}</p> : null}
      {p.homeHref ? <p><a class="button" href={p.homeHref}>{p.homeLabel ?? pick('Volver al inicio', 'Back to home')}</a></p> : null}
    </section>
  );
}

/** Renders a full HTML document (doctype + page). */
export async function renderPage(c: Context<AppEnv>, page: Child, status = 200): Promise<Response> {
  const body = await htmlOf(page);
  return c.html(`<!doctype html>${body}`, status as 200);
}

/** The rendered HTML of a JSX node (sync or async components). */
export async function htmlOf(node: Child): Promise<string> {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  const s = (node as { toString(): string | Promise<string> }).toString();
  return String(await s);
}
