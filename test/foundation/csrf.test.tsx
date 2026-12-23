// §6.5 / §19.3 CSRF: synchronizer token bound to the pre-auth flow (or session), Origin check, Sec-Fetch-Site check;
// login CSRF is prevented because pre-auth forms bind to the flow cookie.
import { createHmac } from 'node:crypto';
import type { Context } from 'hono';
import { describe, expect, it } from 'vitest';
import type { AppEnv } from '../../src/contracts/http.ts';
import { ROUTES } from '../../src/contracts/routes.ts';
import { createApp } from '../../src/platform/http/app.ts';
import { FLOW_COOKIES, ensureFlow, flowBinding } from '../../src/platform/http/flow.ts';
import { FoundationPage, renderPage } from '../../src/platform/http/views.tsx';
import { nullLogger } from '../../src/platform/logging/index.ts';
import { FakeClock } from '../harness/index.ts';
import { TestBrowser } from '../harness/http.ts';

const key = Buffer.alloc(32, 7);
const hmac = (d: Buffer): Buffer => createHmac('sha256', key).update(d).digest();

function app() {
  const origin = 'http://localhost:3000';
  const spec = FLOW_COOKIES.web!;
  const notUsed = () => { throw new Error('not used'); };
  const h = createApp({
    kind: 'web', launchMode: 'dev', https: false, origin: () => origin, plane: 'BO-B', clock: new FakeClock(), log: nullLogger,
    requestId: () => 'req_T' as never, trustProxyCidrs: [], rootDir: process.cwd(), csrfHmac: hmac,
    session: { middleware: async (_c, next) => { await next(); }, csrfBinding: (c) => flowBinding(c, spec) },
    guards: { preAuth: () => async (c, next) => { ensureFlow(c, spec, hmac); await next(); }, borrower: notUsed, borrowerConsentCapable: notUsed, org: notUsed },
  });
  const form = async (c: Context<AppEnv>) => renderPage(c, (
    <FoundationPage title="Entrar" nonce={c.var.nonce} synthetic>
      <form method="post" action="/entrar"><input type="hidden" name="_csrf" value={c.var.csrfToken ?? ''} /><button>Entrar</button></form>
    </FoundationPage>));
  const r = h.routes('onboarding');
  r.get(ROUTES.web.login, { guard: 'pre_auth' }, form);
  r.post(ROUTES.web.login, { guard: 'pre_auth' }, async (c) => c.text('ok'));
  return { h, origin };
}

describe('CSRF (three layers)', () => {
  it('accepts a same-origin POST carrying the token of its own flow', async () => {
    const { h, origin } = app();
    const b = new TestBrowser(h.app, { origin });
    const page = await b.get('/entrar');
    expect(page.setCookies.some((s) => s.startsWith('__Host-pa_flow=') && /HttpOnly/.test(s) && /Secure/.test(s) && /SameSite=Lax/.test(s) && /Path=\//.test(s))).toBe(true);
    expect(b.csrf).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const ok = await b.post('/entrar', {});
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('ok');
  });

  it('refuses a missing or foreign token, a cross-origin Origin and a cross-site Sec-Fetch-Site', async () => {
    const { h, origin } = app();
    const b = new TestBrowser(h.app, { origin });
    await b.get('/entrar');
    expect((await b.post('/entrar', {}, { csrf: false })).status).toBe(403);
    expect((await b.post('/entrar', { _csrf: 'x'.repeat(32) })).status).toBe(403);
    expect((await b.post('/entrar', {}, { headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await b.post('/entrar', {}, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    // login CSRF: a token minted for another browser's flow does not work with this browser's flow cookie
    const attacker = new TestBrowser(h.app, { origin });
    await attacker.get('/entrar');
    const victim = new TestBrowser(h.app, { origin });
    await victim.get('/entrar');
    const forged = await victim.post('/entrar', { _csrf: attacker.csrf as string });
    expect(forged.status).toBe(403);
    expect(forged.text).toContain('La página caducó');
  });

  it('a form navigation of our own page (Referrer-Policy no-referrer ⇒ Origin: null) is accepted only with Sec-Fetch-Site same-origin', async () => {
    // regression (found with a real Chrome in Phase B): with no-referrer, browsers serialize the Origin of a form POST as
    // "null"; the CSRF layer rejected every real form submission while the in-process test browser sent the real origin
    const { h, origin } = app();
    const b = new TestBrowser(h.app, { origin });
    await b.get('/entrar');
    const real = await b.post('/entrar', {}, { headers: { origin: 'null', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate' } });
    expect(real.status).toBe(200);
    expect((await b.post('/entrar', {}, { headers: { origin: 'null', 'sec-fetch-site': 'cross-site' } })).status).toBe(403);   // sandboxed / cross-site
    expect((await b.post('/entrar', {}, { headers: { origin: 'null', 'sec-fetch-site': 'same-site' } })).status).toBe(403);
    const noSite = new TestBrowser(h.app, { origin, bare: true });                                                       // no Sec-Fetch-Site at all
    await noSite.get('/entrar');
    expect((await noSite.post('/entrar', {}, { headers: { origin: 'null' } })).status).toBe(403);
    expect((await b.post('/entrar', { _csrf: 'x'.repeat(32) }, { headers: { origin: 'null', 'sec-fetch-site': 'same-origin' } })).status).toBe(403);   // token still checked
  });

  it('a request without any flow cookie has no valid token', async () => {
    const { h, origin } = app();
    const b = new TestBrowser(h.app, { origin });
    const r = await b.post('/entrar', { _csrf: 'abc' });
    expect(r.status).toBe(403);
  });
});
