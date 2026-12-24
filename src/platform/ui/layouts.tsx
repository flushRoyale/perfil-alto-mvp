// Page layouts (§24.1 item 14): LayoutPublic, LayoutBorrower, LayoutPartner, LayoutConsole. Every page uses one: the
// hashed app.css, the synthetic-data banner outside pilot, the scam footer, the nav pre-wired to ROUTES, logout as a
// POST form with the CSRF token, scripts only by src + nonce (≤ 2 per page: swreg.js on web + one page script).
import type { Context } from 'hono';
import type { Child } from 'hono/jsx';
import type { AppEnv } from '../../contracts/http.ts';
import { ROUTES } from '../../contracts/routes.ts';
import type { ModuleKey } from '../../contracts/vocab.ts';
import { REPO_ROOT } from '../config/load.ts';
import { staticPath } from '../http/routeBuilder.ts';
import { BUTTONS, currentLang, langSwitchHref, pick, scamFooter, syntheticBanner } from '../i18n/index.ts';
import { assetPath } from '../pwa/static.ts';
import { Csrf } from './components.tsx';
import { BORROWER_NAV, CONSOLE_NAV, PARTNER_NAV, PUBLIC_NAV, navFor, navLabel, type NavItem } from './nav.ts';

/** Process-wide UI settings (createPlatform sets them from the config). */
const ui = { synthetic: true };
export function configureUi(o: { launchMode: 'dev' | 'staging' | 'pilot' }): void { ui.synthetic = o.launchMode !== 'pilot'; }
export const uiSynthetic = (): boolean => ui.synthetic;

export type ScriptRef = string | { module: ModuleKey; src: string };

export interface LayoutProps {
  c: Context<AppEnv>;
  title: string;
  children?: Child;
  /** Page scripts (foundation '/static/js/x.js' or { module, src }); swreg.js is added on web pages. */
  scripts?: readonly ScriptRef[];
  /** Same-tab navigation without JS (meta refresh). */
  refreshTo?: string;
  /** Hide the navigation (one-task screens such as PIN entry). */
  bare?: boolean;
}

const css = (): string => assetPath(REPO_ROOT, 'app.css');
const scriptSrc = (s: ScriptRef): string => (typeof s === 'string' ? (s.startsWith('/static/') ? assetPath(REPO_ROOT, s.slice('/static/'.length)) : s) : staticPath(s.module, s.src));

function Nav(p: { items: readonly NavItem[]; current: string }) {
  if (p.items.length === 0) return null;
  return (
    <nav class="nav" aria-label={pick('Menú', 'Menu')}>
      <ul>{p.items.map((i) => <li><a href={i.route.path} {...(p.current === i.route.path ? { 'aria-current': 'page' } : {})}>{navLabel(i)}</a></li>)}</ul>
    </nav>
  );
}

/** ES / EN switch (DESIGN §27.7): the current language is plain text, the other one a link that sets the cookie. */
export function LangSwitch(p: { c: Context<AppEnv> }) {
  const lang = currentLang();
  const item = (l: 'es' | 'en', label: string, name: string) => (lang === l
    ? <strong lang={l} aria-current="true" title={name}>{label}</strong>
    : <a href={langSwitchHref(p.c, l)} lang={l} hreflang={l} title={name}>{label}</a>);
  return (
    <nav class="lang-switch" aria-label="Idioma / Language">
      {item('es', 'ES', 'Español')}<span aria-hidden="true"> / </span>{item('en', 'EN', 'English')}
    </nav>
  );
}

function Logout(p: { c: Context<AppEnv> }) {
  return (
    <form method="post" action={ROUTES.web.logout.path} class="logout">
      <Csrf c={p.c} />
      <button type="submit" class="link">{BUTTONS.logout}</button>
    </form>
  );
}

/** The HTML document shared by every layout. */
export function Document(p: LayoutProps & { appClass: string; header?: Child; footer?: Child; web?: boolean; nonce?: string }) {
  const nonce = p.nonce ?? p.c.var.nonce;
  const scripts = [...(p.web ? ['/static/js/swreg.js'] : []), ...(p.scripts ?? [])];
  return (
    <html lang={currentLang() === 'en' ? 'en' : 'es-BO'}>
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{`${p.title} · Perfil Alto`}</title>
        <link rel="stylesheet" href={css()} />
        <link rel="icon" href={assetPath(REPO_ROOT, 'icons/icon.svg')} type="image/svg+xml" />
        {p.web ? <link rel="manifest" href={ROUTES.web.manifest.path} /> : null}
        <meta name="theme-color" content="#0b5d4b" />
        {p.refreshTo ? <meta http-equiv="refresh" content={`0;url=${p.refreshTo}`} /> : null}
      </head>
      <body class={p.appClass}>
        <a class="skip" href="#main">{pick('Ir al contenido', 'Skip to content')}</a>
        {uiSynthetic() ? <p class="banner-synthetic" role="status">{syntheticBanner()}</p> : null}
        {p.header ?? null}
        <main id="main">{p.children}</main>
        <footer class="footer">
          {p.footer ?? null}
          <p class="scam-footer">{scamFooter()}</p>
        </footer>
        {scripts.map((s) => <script src={scriptSrc(s)} nonce={nonce} defer></script>)}
      </body>
    </html>
  );
}

const PublicFooter = () => (
  <ul class="footer-links">
    <li><a href={ROUTES.web.complaintsPublic.path}>{pick('Reclamos y contacto', 'Complaints and contact')}</a></li>
    <li><a href={ROUTES.web.legalIndex.path}>{pick('Textos legales', 'Legal texts')}</a></li>
    <li><a href={ROUTES.web.verify.path}>{pick('Verificar una constancia', 'Verify an income letter')}</a></li>
  </ul>
);

export function LayoutPublic(p: LayoutProps) {
  const header = (
    <header class="top">
      <a class="brand" href={ROUTES.web.home.path}>Perfil Alto</a>
      {p.bare ? null : <Nav items={PUBLIC_NAV} current={p.c.req.path} />}
      <LangSwitch c={p.c} />
    </header>
  );
  return <Document {...p} appClass="app-web public" web header={header} footer={<PublicFooter />} />;
}

export function LayoutBorrower(p: LayoutProps) {
  const header = (
    <header class="top">
      <a class="brand" href={ROUTES.web.sHome.path}>Perfil Alto</a>
      {p.bare ? null : <Nav items={BORROWER_NAV} current={p.c.req.path} />}
      {p.c.var.borrower ? <Logout c={p.c} /> : null}
      <LangSwitch c={p.c} />
    </header>
  );
  return <Document {...p} appClass="app-web borrower" web header={header} footer={<PublicFooter />} />;
}

function OrgHeader(p: { c: Context<AppEnv>; items: readonly NavItem[]; home: string; bare?: boolean | undefined }) {
  const u = p.c.var.orgUser ?? null;
  return (
    <header class="top">
      <a class="brand" href={p.home}>Perfil Alto</a>
      {p.bare ? null : <Nav items={navFor(p.items, u)} current={p.c.req.path} />}
      {u ? <span class="who">{u.displayLabel}</span> : null}
      {u ? (
        <form method="post" action={(p.c.var.appKind === 'console' ? ROUTES.console.logout : ROUTES.partner.logout).path} class="logout">
          <Csrf c={p.c} />
          <button type="submit" class="link">{BUTTONS.logout}</button>
        </form>
      ) : null}
      <LangSwitch c={p.c} />
    </header>
  );
}

export function LayoutPartner(p: LayoutProps) {
  const u = p.c.var.orgUser;
  const home = u?.orgKind === 'gremio' ? ROUTES.partner.promoterHome.path : ROUTES.partner.home.path;
  return <Document {...p} appClass="app-partner" header={<OrgHeader c={p.c} items={PARTNER_NAV} home={home} bare={p.bare} />} />;
}

export function LayoutConsole(p: LayoutProps) {
  return <Document {...p} appClass="app-console" header={<OrgHeader c={p.c} items={CONSOLE_NAV} home={ROUTES.console.home.path} bare={p.bare} />} />;
}

/** The layout of the listener serving this request (status pages shared by the foundation). */
export function LayoutFor(p: LayoutProps) {
  switch (p.c.var.appKind) {
    case 'partner': return <LayoutPartner {...p} />;
    case 'console': return <LayoutConsole {...p} />;
    case 'web': return p.c.var.borrower ? <LayoutBorrower {...p} /> : <LayoutPublic {...p} />;
    default: return <Document {...p} appClass="app-devtools" />;
  }
}
