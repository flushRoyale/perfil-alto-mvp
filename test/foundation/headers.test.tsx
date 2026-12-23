// §19.2 response headers (exact CSP with the per-response nonce, HSTS, no-store rules), §19.1 hostCheck and waf-lite.
import type { Context } from 'hono';
import { describe, expect, it } from 'vitest';
import type { AppEnv } from '../../src/contracts/http.ts';
import { ROUTES } from '../../src/contracts/routes.ts';
import { createApp } from '../../src/platform/http/app.ts';
import { FoundationPage, renderPage } from '../../src/platform/http/views.tsx';
import { htmlCsp } from '../../src/platform/security/csp.ts';
import { mustNotStore } from '../../src/platform/security/headers.ts';
import { wafProblem } from '../../src/platform/security/wafLite.ts';
import { nullLogger } from '../../src/platform/logging/index.ts';
import { FakeClock } from '../harness/index.ts';
import { TestBrowser } from '../harness/http.ts';

const EXACT_CSP = (n: string): string => `default-src 'none'; script-src 'self' 'nonce-${n}'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; font-src 'none'; object-src 'none'; frame-src 'none'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'`;

function webApp(o: { https?: boolean; launchMode?: 'dev' | 'staging' | 'pilot'; kind?: 'web' | 'partner' | 'console' } = {}) {
  const clock = new FakeClock();
  const kind = o.kind ?? 'web';
  const origin = `${o.https ? 'https' : 'http'}://localhost:${kind === 'web' ? 3000 : kind === 'partner' ? 3100 : 3200}`;
  let n = 0;
  const h = createApp({
    kind, launchMode: o.launchMode ?? 'dev', https: o.https ?? false, origin: () => origin, plane: 'BO-B', clock, log: nullLogger,
    requestId: () => `req_TEST${++n}` as never, trustProxyCidrs: [], rootDir: process.cwd(),
  });
  // a public foundation page with a script tag, and a camera page
  const page = (title: string) => async (c: Context<AppEnv>) =>
    renderPage(c, <FoundationPage title={title} nonce={c.var.nonce} synthetic scripts={['/static/js/poll.js']}><p>{title}</p></FoundationPage>);
  if (kind === 'web') {
    h.routes('foundation').get(ROUTES.web.offline, { guard: 'public' }, page('offline'));
    h.app.get('/s/registro/ci-frente', page('camara'));
    h.app.get('/s/inicio', page('inicio'));
  } else {
    h.app.get('/p/inicio', page('inicio'));
  }
  return { h, origin, clock };
}

describe('§19.2 response headers', () => {
  it('HTML pages carry the exact CSP with a fresh nonce that matches the page scripts', async () => {
    const { h, origin } = webApp();
    const b = new TestBrowser(h.app, { origin });
    const r1 = await b.get('/offline');
    const r2 = await b.get('/offline');
    expect(r1.status).toBe(200);
    const csp1 = r1.headers.get('content-security-policy') as string;
    const nonce1 = /'nonce-([^']+)'/.exec(csp1)?.[1] as string;
    const nonce2 = /'nonce-([^']+)'/.exec(r2.headers.get('content-security-policy') as string)?.[1];
    expect(csp1).toBe(EXACT_CSP(nonce1));
    expect(Buffer.from(nonce1, 'base64')).toHaveLength(16);
    expect(nonce2).not.toBe(nonce1);
    expect(r1.text).toMatch(new RegExp(`<script src="/static/js/poll\\.[0-9a-f]{8}\\.js" nonce="${nonce1.replace(/[+/=]/g, (ch) => `\\${ch}`)}" defer="">`));   // hashed name (§10.9)
    expect(r1.headers.get('x-frame-options')).toBe('DENY');
    expect(r1.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r1.headers.get('referrer-policy')).toBe('no-referrer');
    expect(r1.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(r1.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(r1.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(r1.headers.get('permissions-policy')).toBe('camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), browsing-topics=()');
    expect(r1.headers.get('server')).toBeNull();
    expect(r1.headers.get('x-powered-by')).toBeNull();
    expect(r1.headers.get('strict-transport-security')).toBeNull();          // plain HTTP in dev
  });

  it('camera pages allow camera=(self); /s/* is no-store', async () => {
    const { h, origin } = webApp();
    const b = new TestBrowser(h.app, { origin });
    const cam = await b.get('/s/registro/ci-frente');
    expect(cam.headers.get('permissions-policy')).toMatch(/^camera=\(self\), microphone=\(\)/);
    expect(cam.headers.get('cache-control')).toBe('no-store');
    const off = await b.get('/offline');
    expect(off.headers.get('cache-control')).toBeNull();
  });

  it('HTTPS listeners send HSTS on every response and upgrade-insecure-requests in the CSP', async () => {
    const staging = webApp({ https: true, launchMode: 'staging' });
    const b = new TestBrowser(staging.h.app, { origin: staging.origin });
    const r = await b.get('/offline');
    expect(r.headers.get('strict-transport-security')).toBe('max-age=63072000; includeSubDomains; preload');
    const nonce = /'nonce-([^']+)'/.exec(r.headers.get('content-security-policy') as string)?.[1] as string;
    expect(r.headers.get('content-security-policy')).toBe(`${EXACT_CSP(nonce)}; upgrade-insecure-requests`);
    expect(htmlCsp(nonce, { https: true })).toBe(r.headers.get('content-security-policy'));
    const missing = await b.get('/no-existe');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('strict-transport-security')).toBe('max-age=63072000; includeSubDomains; preload');
    const dev = webApp({ https: true, launchMode: 'dev' });
    const d = await new TestBrowser(dev.h.app, { origin: dev.origin }).get('/offline');
    expect(d.headers.get('strict-transport-security')).toBe('max-age=300');
  });

  it('partner and console pages are always no-store', async () => {
    for (const kind of ['partner', 'console'] as const) {
      const { h, origin } = webApp({ kind });
      const r = await new TestBrowser(h.app, { origin }).get('/p/inicio');
      expect(r.headers.get('cache-control')).toBe('no-store');
    }
    expect(mustNotStore('web', '/verificar/CRT-1')).toBe(true);
    expect(mustNotStore('web', '/r/ABCDEFGH')).toBe(true);
    expect(mustNotStore('web', '/entrar')).toBe(true);
    expect(mustNotStore('web', '/como-funciona')).toBe(false);
    expect(mustNotStore('api', '/v0/applicants/x')).toBe(true);
    expect(mustNotStore('partner', '/static/app.css')).toBe(false);
  });
});

describe('§19.1 hostCheck and waf-lite', () => {
  it('refuses a Host that is not the listener origin with 421', async () => {
    const { h } = webApp();
    const res = await h.app.request('http://evil.example/offline', { headers: { host: 'evil.example' } });
    expect(res.status).toBe(421);
    expect(await res.text()).not.toContain('evil');
  });

  it('rejects traversal, control characters, script-y queries and odd methods', () => {
    const H = new Headers();
    expect(wafProblem({ method: 'TRACE', url: 'http://localhost:3000/', headers: H })?.rule).toBe('method');
    expect(wafProblem({ method: 'GET', url: 'http://localhost:3000/s/%2e%2e/x', headers: H })?.rule).toBe('path');
    expect(wafProblem({ method: 'GET', url: 'http://localhost:3000/a/../b', headers: H })?.rule).toBe('path');
    expect(wafProblem({ method: 'GET', url: 'http://localhost:3000/a%00b', headers: H })?.rule).toBe('path');
    expect(wafProblem({ method: 'GET', url: 'http://localhost:3000/x?q=%3Cscript%3E', headers: H })?.rule).toBe('query_script');
    expect(wafProblem({ method: 'GET', url: `http://localhost:3000/${'a'.repeat(3000)}`, headers: H })?.rule).toBe('url_length');
    expect(wafProblem({ method: 'GET', url: 'http://localhost:3000/s/inicio?next=%2Fs%2Fperfil', headers: H })).toBeNull();
  });

  it('serves the waf refusal as the generic 400 page', async () => {
    const { h, origin } = webApp();
    const r = await new TestBrowser(h.app, { origin }).get('/x?q=<script>alert(1)</script>');
    expect(r.status).toBe(400);
    expect(r.text).toContain('Revisa los datos e intenta otra vez.');
    expect(r.text).not.toContain('alert(1)');
  });
});
