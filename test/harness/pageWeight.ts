// Page-weight budget helper (§10.9, §21.4): gzip size of the HTML and of every same-origin subresource of a page
// (stylesheets, scripts, images, the icon sprite), request and <script> counts, no font files, no third-party URL, and
// the derived 3G time (bytes × 8 / 400 kbps + 3 RTT × 450 ms). The favicon and the web manifest are browser-chrome
// requests (cached, not render-blocking) and are not counted. Per-module tests call it on their pages; Phase C's
// test/e2e/page-weight.test.ts crawls every borrower page with it.
import { gzipSync } from 'node:zlib';

export const PAGE_BUDGET = { htmlGzip: 20 * 1024, totalGzip: 60 * 1024, scripts: 2, requests: 5, jsGzip: 15 * 1024, cameraJsGzip: 20 * 1024, threeGSeconds: 3 } as const;

export interface PageWeightReport {
  path: string;
  htmlGzip: number;
  totalGzip: number;
  requests: number;
  scripts: number;
  resources: { url: string; gzip: number; type: 'css' | 'js' | 'img' | 'svg' | 'other' }[];
  jsMaxGzip: number;
  fonts: string[];
  thirdParty: string[];
  threeGSeconds: number;
  violations: string[];
}

const gz = (s: string | Uint8Array): number => gzipSync(typeof s === 'string' ? Buffer.from(s, 'utf8') : s, { level: 9 }).length;

/** Same-origin subresource URLs of an HTML page (first view). */
export function subresources(html: string): { url: string; type: PageWeightReport['resources'][number]['type'] }[] {
  const out = new Map<string, PageWeightReport['resources'][number]['type']>();
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const rel = /rel="([^"]+)"/i.exec(tag)?.[1]?.toLowerCase() ?? '';
    const href = /href="([^"]+)"/i.exec(tag)?.[1];
    if (!href || rel.includes('icon') || rel === 'manifest') continue;
    out.set(href, rel.includes('stylesheet') ? 'css' : 'other');
  }
  for (const m of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi)) out.set(m[1] as string, 'js');
  for (const m of html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)) out.set(m[1] as string, 'img');
  for (const m of html.matchAll(/<use\b[^>]*\bhref="([^"#]+)#/gi)) out.set(m[1] as string, 'svg');
  return [...out].map(([url, type]) => ({ url, type }));
}

/**
 * Measures a rendered page. `fetch(path)` loads a same-origin subresource (e.g. a TestBrowser GET). `camera`: the
 * capture pages may load up to 20 KB of JS; `home`: the 3G time budget applies.
 */
export async function pageWeight(page: { path: string; html: string }, fetch: (path: string) => Promise<string | Uint8Array>,
  o: { camera?: boolean; home?: boolean } = {}): Promise<PageWeightReport> {
  const htmlGzip = gz(page.html);
  const resources: PageWeightReport['resources'] = [];
  const thirdParty: string[] = [];
  for (const r of subresources(page.html)) {
    if (/^(https?:)?\/\//i.test(r.url)) { thirdParty.push(r.url); continue; }
    resources.push({ url: r.url, type: r.type, gzip: gz(await fetch(r.url)) });
  }
  for (const m of page.html.matchAll(/\b(?:src|href|action)="((?:https?:)?\/\/[^"]+)"/gi)) if (!thirdParty.includes(m[1] as string)) thirdParty.push(m[1] as string);
  const fonts = [...page.html.matchAll(/["'(]([^"'()]+\.(?:woff2?|ttf|otf|eot))\b/gi)].map((m) => m[1] as string);
  const scripts = [...page.html.matchAll(/<script\b/gi)].length;
  const totalGzip = htmlGzip + resources.reduce((a, r) => a + r.gzip, 0);
  const jsMaxGzip = Math.max(0, ...resources.filter((r) => r.type === 'js').map((r) => r.gzip));
  const requests = 1 + resources.length;
  const threeGSeconds = (totalGzip * 8) / 400_000 + 3 * 0.45;
  const v: string[] = [];
  if (htmlGzip > PAGE_BUDGET.htmlGzip) v.push(`HTML ${htmlGzip} B gz > ${PAGE_BUDGET.htmlGzip}`);
  if (totalGzip > PAGE_BUDGET.totalGzip) v.push(`first view ${totalGzip} B gz > ${PAGE_BUDGET.totalGzip}`);
  if (scripts > PAGE_BUDGET.scripts) v.push(`${scripts} <script> tags > ${PAGE_BUDGET.scripts}`);
  if (requests > PAGE_BUDGET.requests) v.push(`${requests} requests > ${PAGE_BUDGET.requests}`);
  const jsCap = o.camera ? PAGE_BUDGET.cameraJsGzip : PAGE_BUDGET.jsGzip;
  if (jsMaxGzip > jsCap) v.push(`a script of ${jsMaxGzip} B gz > ${jsCap}`);
  if (fonts.length) v.push(`font files: ${fonts.join(', ')}`);
  if (thirdParty.length) v.push(`third-party URLs: ${thirdParty.join(', ')}`);
  if (o.home && threeGSeconds > PAGE_BUDGET.threeGSeconds) v.push(`3G time ${threeGSeconds.toFixed(2)} s > ${PAGE_BUDGET.threeGSeconds}`);
  return { path: page.path, htmlGzip, totalGzip, requests, scripts, resources, jsMaxGzip, fonts, thirdParty, threeGSeconds, violations: v };
}
