// Static demo site (GitHub Pages): runs the platform in memory with the synthetic personas (the test harness, no
// network), walks the core story in English and in Spanish, and saves each page as static HTML:
//   borrower: public home → sign in → home → profile → share → PIN → code → share now → receipt
//   lender:   inbox → application (underwriting dashboard) → credit memo PDF → portfolio view
//   borrower: home → my data → permissions → who saw my data
// Forms become links to the next captured step (input names, hidden fields and scripts are removed, so nothing is
// ever sent); links to pages outside the snapshot are disabled. Usage: npx tsx tools/static-site.ts [outDir]
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DEV_PIN, PERSONAS } from '../src/contracts/personas.ts';
import { createTestPlatform, type TestPlatform } from '../test/harness/createTestPlatform.ts';
import type { TestBrowser } from '../test/harness/http.ts';

type Lang = 'en' | 'es';
const REPO = 'https://github.com/flushRoyale/perfil-alto-mvp';
const OUT = resolve(process.argv[2] ?? 'var/site');
const juana = PERSONAS.borrowers.juana;

interface Captured { name: string; html: string; next?: string; from: TestBrowser }
const assets = new Map<string, TestBrowser>();                        // /static/... path → a browser that can fetch it
const files = new Map<string, Buffer>();                              // /static/... path → bytes (fetched while the platform runs)

const loc = (r: { location: string | null }): string => r.location ?? '';
async function page(b: TestBrowser, path: string): Promise<string> {
  const r = await b.get(path);
  if (r.status !== 200) throw new Error(`GET ${path} → ${r.status}`);
  return r.text;
}

/** The story in one language, on a fresh platform. */
async function story(lang: Lang): Promise<{ pages: Captured[]; memo: Buffer; paths: Map<string, string> }> {
  const t: TestPlatform = await createTestPlatform({ modules: ['onboarding', 'profile', 'consent', 'lender', 'selfservice'], fakes: 'others', listeners: [] });
  try {
    await t.drainEvents();
    const pages: Captured[] = [];
    const paths = new Map<string, string>();                          // app path → page name (for link rewriting)
    const add = (name: string, html: string, from: TestBrowser, next?: string, path?: string): void => {
      pages.push({ name, html, from, ...(next ? { next } : {}) });
      if (path) paths.set(path, name);
    };
    const choose = async (b: TestBrowser, path: string): Promise<void> => { await b.get(`${path}?lang=${lang}`); };

    const visitor = t.browser('web');
    await choose(visitor, '/');
    add('index', await page(visitor, '/'), visitor, undefined, '/');
    add('sign-in', await page(visitor, '/entrar'), visitor, 'home-new-phone', '/entrar');

    await t.asBorrower('juana');
    t.clock.advance('25h');                                           // a new phone waits 24 h before it can share
    const b = (await t.asBorrower('juana')).browser;
    await choose(b, '/s/inicio');
    add('home-new-phone', await page(b, '/s/inicio'), b);
    add('profile', await page(b, '/s/perfil'), b, undefined, '/s/perfil');
    add('income', await page(b, '/s/perfil/ingresos'), b, undefined, '/s/perfil/ingresos');

    const review = loc(await b.get('/s/compartir'));
    add('share', await page(b, review), b, 'confirm-pin', '/s/compartir');
    const challenge = loc(await b.post(review, { accion: 'confirmar', s_business: '1' }));
    add('confirm-pin', await page(b, challenge), b, 'confirm-code');
    await b.post(challenge, { pin: DEV_PIN });
    await t.runNotify();
    add('confirm-code', await page(b, challenge), b, 'share-ready');
    await b.post(challenge, { codigo: t.outbox.otpFor(juana.phone) as string });
    add('share-ready', await page(b, review), b, 'receipt');
    const done = loc(await b.post(review, { accion: 'confirmar', s_business: '1' }));
    add('receipt', await page(b, done), b);
    await t.drainEvents();

    const ana = (await t.asOrgUser('ana')).browser;
    await choose(ana, '/p/inicio');
    add('lender-inbox', await page(ana, '/p/inicio'), ana, undefined, '/p/inicio');
    const appId = (await t.sql('BO-B', 'SELECT id FROM loan_applications WHERE borrower_id = $1', [juana.id]))[0]?.['id'] as string;
    add('lender-application', await page(ana, `/p/clientes/${appId}`), ana, 'lender-application', `/p/clientes/${appId}`);
    const memo = await ana.bytes(`/p/clientes/${appId}/informe.pdf`);
    if (memo.status !== 200 || memo.contentType !== 'application/pdf') throw new Error(`memo → ${memo.status}`);
    paths.set(`/p/clientes/${appId}/informe.pdf`, '../memo.pdf');
    const raul = (await t.asOrgUser('raul')).browser;
    await choose(raul, '/p/panel');
    add('lender-portfolio', await page(raul, '/p/panel'), raul, undefined, '/p/panel');

    add('home', await page(b, '/s/inicio'), b, undefined, '/s/inicio');
    add('my-data', await page(b, '/s/mis-datos'), b, undefined, '/s/mis-datos');
    const permissions = await page(b, '/s/mis-datos/consentimientos');
    add('permissions', permissions, b, undefined, '/s/mis-datos/consentimientos');
    const detail = /href="(\/s\/mis-datos\/consentimientos\/[0-9a-f-]{36})"/.exec(permissions)?.[1];
    if (detail) add('permission', await page(b, detail), b, undefined, detail);
    add('access-log', await page(b, '/s/mis-datos/accesos'), b, undefined, '/s/mis-datos/accesos');
    paths.set(done, 'receipt');
    paths.set(review, 'share');

    for (const p of pages) for (const m of p.html.matchAll(/(?:href|src)="(\/static\/[^"#]+)[^"]*"/g)) if (!m[1]?.endsWith('.js')) assets.set(m[1] as string, p.from);
    for (const [path, from] of assets) if (!files.has(path)) {
      const r = await from.bytes(path);
      if (r.status !== 200) throw new Error(`asset ${path} → ${r.status}`);
      files.set(path, r.body);
    }
    return { pages, memo: memo.body, paths };
  } finally {
    await t.close();
  }
}

const NOTE: Record<Lang, string> = {
  en: `Static snapshot of the <a href="../index.html">Perfil Credit Bolivia demo</a> (synthetic data). Buttons move to the next step; nothing is sent. <a href="${REPO}">Code and how to run the real app</a>.`,
  es: `Copia estática de la <a href="../index.html">demostración de Perfil Credit Bolivia</a> (datos sintéticos). Los botones llevan al siguiente paso; no se envía nada. <a href="${REPO}">Código y cómo correr la app real</a>.`,
};
const SNAPSHOT_CSS = '<style>.snapshot-note{margin:0;padding:.5rem 1rem;background:#1f2937;color:#f9fafb;font-size:.9rem;text-align:center}.snapshot-note a{color:#a7f3d0}a[aria-disabled="true"]{opacity:.55;cursor:not-allowed}</style>';

/** App HTML → static HTML for one page. */
function staticHtml(p: Captured, lang: Lang, paths: Map<string, string>): string {
  const target = (href: string): string | null => {
    const path = href.split(/[?#]/)[0] as string;
    const name = paths.get(path);
    return name ? (name.endsWith('.pdf') ? name : `${name}.html`) : null;
  };
  let h = p.html;
  h = h.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link rel="manifest"[^>]*>/g, '').replace(/<meta http-equiv="refresh"[^>]*>/g, '');
  h = h.replace(/<input type="hidden"[^>]*>/g, '');
  h = h.replace(/<(?:input|select|textarea|button)\b[^>]*>/g, (tag) => tag.replace(/\s(?:name|required|pattern|minlength|maxlength|autofocus|autocomplete)(?:="[^"]*")?(?=[\s/>])/g, ''));
  h = h.replace(/\sdata-(?:poll|interval|max|timeout)="[^"]*"/g, '');
  h = h.replace(/(href|src)="\/static\//g, '$1="../static/');
  // the language switch: the same page in the other language
  h = h.replace(/href="\?lang=(es|en)[^"]*"/g, (_m, l: string) => `href="../${l}/${p.name}.html"`);
  // forms: GET to the next captured step (no field has a name, so nothing is added to the URL)
  h = h.replace(/<form\b[^>]*>/g, (tag) => {
    const action = /action="([^"]*)"/.exec(tag)?.[1] ?? '';
    const to = /\/salir$/.test(action) ? 'index.html' : p.next ? `${p.next}.html` : target(action) ?? `${p.name}.html`;
    const cls = /class="([^"]*)"/.exec(tag)?.[1];
    return `<form method="get" action="${to}"${cls ? ` class="${cls}"` : ''}>`;
  });
  // links: captured pages, the memo, or disabled
  h = h.replace(/<a\b([^>]*?)href="(\/[^"]*)"([^>]*)>/g, (_m, pre: string, href: string, post: string) => {
    const to = target(href);
    return to ? `<a${pre}href="${to}"${post}>` : `<a${pre}aria-disabled="true" title="${lang === 'en' ? 'Not part of this snapshot' : 'No está en esta copia'}"${post}>`;
  });
  h = h.replace(/ · Perfil Alto<\/title>/, ' · Perfil Credit Bolivia</title>');
  h = h.replace('</head>', `${SNAPSHOT_CSS}</head>`);
  h = h.replace(/<body([^>]*)>/, `<body$1><p class="snapshot-note">${NOTE[lang]}</p>`);
  return h;
}

function landing(css: string): string {
  const steps: Record<Lang, [string, string][]> = {
    en: [['index', 'Public page'], ['sign-in', 'Sign in (phone, WhatsApp code, PIN)'], ['profile', 'The merchant\'s profile'], ['share', 'Choose what to share with Banco A'],
      ['confirm-pin', 'Confirm with PIN and code'], ['receipt', 'Signed receipt'], ['lender-inbox', 'Lender: applications'], ['lender-application', 'Lender: underwriting dashboard'],
      ['lender-portfolio', 'Lender: simulated portfolio'], ['access-log', 'Merchant: who saw my data']],
    es: [['index', 'Página pública'], ['sign-in', 'Entrar (celular, código por WhatsApp, PIN)'], ['profile', 'El perfil de la comerciante'], ['share', 'Elegir qué compartir con Banco A'],
      ['confirm-pin', 'Confirmar con PIN y código'], ['receipt', 'Comprobante firmado'], ['lender-inbox', 'Entidad: solicitudes'], ['lender-application', 'Entidad: panel de evaluación'],
      ['lender-portfolio', 'Entidad: cartera simulada'], ['access-log', 'Comerciante: quién vio mis datos']],
  };
  const list = (l: Lang) => steps[l].map(([n, label]) => `<li><a href="${l}/${n}.html">${label}</a></li>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Perfil Credit Bolivia · demo</title><link rel="stylesheet" href="${css}"><style>.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:1.5rem}main{max-width:60rem}</style></head>
<body class="app-web public"><p class="banner-synthetic" role="status">Synthetic data · Datos sintéticos</p>
<header class="top"><span class="brand">Perfil Credit Bolivia</span></header><main id="main">
<h1>Perfil Credit Bolivia: consent-based credit underwriting for micro-merchants (MVP)</h1>
<p>A merchant in El Alto, Bolivia, shares her verified QR sales, costs and debts with one lender, for one application, confirmed with a PIN. The lender gets a cash-flow analysis against its credit policy and a credit memo; the merchant sees every access. These pages are a static snapshot of the real app (working name: Perfil Alto) run on synthetic data.</p>
<p><a class="button" href="memo.pdf">Credit memo (PDF)</a> <a class="button secondary" href="${REPO}">Code on GitHub</a></p>
<div class="cols"><section class="card"><h2>English</h2><ol>${list('en')}</ol></section>
<section class="card" lang="es"><h2>Español</h2><ol>${list('es')}</ol></section></div>
<p class="hint">Every person, number and institution is synthetic; "Banco A" is a fictional lender. Regulatory points are pending counsel. Not a launched product.</p>
</main></body></html>`;
}

async function main(): Promise<void> {
  rmSync(OUT, { recursive: true, force: true });
  let memo: Buffer | null = null;
  for (const lang of ['en', 'es'] as const) {
    const s = await story(lang);
    for (const p of s.pages) {
      const file = join(OUT, lang, `${p.name}.html`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, staticHtml(p, lang, s.paths));
    }
    memo ??= s.memo;
    console.log(`${lang}: ${s.pages.length} pages`);
  }
  for (const [path, body] of files) {
    const file = join(OUT, path.slice(1));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  writeFileSync(join(OUT, 'memo.pdf'), memo as Buffer);
  const css = [...files.keys()].find((p) => /\/app\.[0-9a-f]+\.css$/.test(p)) ?? '/static/app.css';
  writeFileSync(join(OUT, 'index.html'), landing(css.slice(1)));
  writeFileSync(join(OUT, '.nojekyll'), '');
  console.log(`assets: ${files.size} · site written to ${OUT}`);
}

await main();
