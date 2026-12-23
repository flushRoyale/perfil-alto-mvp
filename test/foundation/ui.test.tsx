// UI kit (§24.1 item 14, §10.4, §10.12, §15.3): layouts (banner outside pilot, scam footer, nav from ROUTES filtered by
// permission, logout as a CSRF POST, scripts by src + nonce, ≤ 2 per page), components (TierBadge, Masked, PinPad,
// Field, Stepper, AudioButton, Money, DateTime, Card, StatusPage, ErrorPage, Csrf, Script, Sprite) and the page-weight
// helper on a real page. No inline <script> or style= anywhere.
import { Hono, type Context } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppEnv, OrgUserCtx } from '../../src/contracts/http.ts';
import { ROUTES } from '../../src/contracts/routes.ts';
import { htmlOf, renderPage } from '../../src/platform/http/views.tsx';
import {
  AudioButton, Card, CONSOLE_NAV, Csrf, DateTime, ErrorPage, Field, LayoutConsole, LayoutPartner, LayoutPublic, Masked, Money, PinPad, Script, Sprite,
  StatusPage, Stepper, TierBadge, configureUi, maskCi, maskName, maskPhone, navFor,
} from '../../src/platform/ui/index.ts';
import { pageWeight } from '../harness/pageWeight.ts';
import { createTestPlatform, type TestPlatform } from '../harness/createTestPlatform.ts';

async function page(render: (c: Context<AppEnv>) => Promise<Response>, vars: Partial<AppEnv['Variables']> = {}): Promise<string> {
  const app = new Hono<AppEnv>();
  app.get('/x', async (c) => {
    c.set('nonce', 'TESTNONCE');
    c.set('csrfToken', 'TOKEN123');
    c.set('appKind', 'web');
    for (const [k, v] of Object.entries(vars)) (c.set as (k: string, v: unknown) => void)(k, v);
    return render(c as unknown as Context<AppEnv>);
  });
  const r = await app.request('/x');
  return r.text();
}

const user = (perms: string[]): OrgUserCtx => ({ can: (p: string) => perms.includes(p) } as unknown as OrgUserCtx);

describe('layouts', () => {
  it('public layout: lang, hashed CSS, synthetic banner, scam footer, nav from ROUTES, swreg + page script with the nonce', async () => {
    configureUi({ launchMode: 'dev' });
    const html = await page((c) => renderPage(c, <LayoutPublic c={c} title="Prueba" scripts={['/static/js/poll.js']}><p>hola</p></LayoutPublic>));
    expect(html).toMatch(/^<!doctype html><html lang="es-BO">/);
    expect(html).toMatch(/<link rel="stylesheet" href="\/static\/app\.[0-9a-f]{8}\.css"\/>/);
    expect(html).toContain('Datos sintéticos · solo pruebas');
    expect(html).toContain('Nunca te pediremos tu PIN ni dinero para «desbloquear» un crédito.');
    expect(html).toContain(`href="${ROUTES.web.howItWorks.path}"`);
    const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
    expect(scripts).toHaveLength(2);
    for (const s of scripts) expect(s).toMatch(/src="\/static\/js\/[a-z]+\.[0-9a-f]{8}\.js" nonce="TESTNONCE"/);
    expect(html).not.toMatch(/\sstyle=|<script>(?!<\/script>)|<script(?![^>]*\bsrc=)/);
  });

  it('pilot hides the synthetic banner', async () => {
    configureUi({ launchMode: 'pilot' });
    try {
      const html = await page((c) => renderPage(c, <LayoutPublic c={c} title="Prueba"><p>x</p></LayoutPublic>));
      expect(html).not.toContain('Datos sintéticos');
    } finally { configureUi({ launchMode: 'dev' }); }
  });

  it('org layouts: nav filtered by permission, display label, logout POST with the CSRF token', async () => {
    const u = { ...user(['review.take', 'alerts.read']), displayLabel: 'Revisor 1', orgKind: 'platform' } as unknown as OrgUserCtx;
    const html = await page((c) => renderPage(c, <LayoutConsole c={c} title="Consola"><p>x</p></LayoutConsole>), { orgUser: u, appKind: 'console' });
    expect(html).toContain('href="/c/revisiones"');
    expect(html).toContain('href="/c/seguridad/alertas"');
    expect(html).not.toContain('href="/c/usuarios"');
    expect(html).toContain('Revisor 1');
    expect(html).toMatch(/<form method="post" action="\/salir" class="logout"><input type="hidden" name="_csrf" value="TOKEN123"\/>/);
    expect(navFor(CONSOLE_NAV, null).map((i) => i.route.path)).toEqual(['/c/inicio']);
    const p = await page((c) => renderPage(c, <LayoutPartner c={c} title="Portal"><p>x</p></LayoutPartner>), { appKind: 'partner' });
    expect(p).toContain('app-partner');
  });
});

describe('components', () => {
  it('TierBadge shows the mark and the exact tier label (+ source and date)', async () => {
    const h = await htmlOf(<div><TierBadge tier="verified" at={new Date('2026-10-01T15:00:00Z')} /><TierBadge tier="self_reported" evidence="document_attached" /></div>);
    expect(h).toContain('Verificado · 01/10/2026');
    expect(h).toContain('Declarado, con documento');
    expect(h).toContain('tier-self-reported-doc');
  });

  it('Masked masks by default (§15.3) and shows the value only when unmasked', async () => {
    expect(await htmlOf(<Masked kind="ci" value="9990012 LP" />)).toContain('****012 LP');
    expect(await htmlOf(<Masked kind="name" value="Juana Mamani Quispe" />)).toContain('Juana M. Q.');
    expect(await htmlOf(<Masked kind="phone" value="+59170000001" unmasked />)).toContain('+59170000001');
    expect(maskName('Juana Mamani Quispe')).toBe('Juana M. Q.');
    expect(maskCi({ number: '9990012', expedition: 'LP' })).toBe('****012 LP');
    expect(maskPhone('+59170000001')).toBe('+591 7••• ••01');
  });

  it('form components: labels, numeric PIN never autofilled, errors linked and announced', async () => {
    const pin = await htmlOf(<PinPad label="Tu PIN" error="PIN incorrecto" />);
    expect(pin).toMatch(/inputmode="numeric"/);
    expect(pin).toMatch(/autocomplete="off"/);
    expect(pin).toMatch(/aria-describedby="pin-hint pin-error"/);
    expect(pin).toMatch(/role="alert"/);
    const f = await htmlOf(<Field name="telefono" label="Tu número" inputmode="tel" hint="+591" error="Revisa el número" />);
    expect(f).toMatch(/<label for="telefono">Tu número<\/label>/);
    expect(f).toMatch(/aria-invalid="true"/);
    expect(await htmlOf(<Stepper current={2} total={5} />)).toContain('Paso 2 de 5');
  });

  it('AudioButton is hidden until speak.js enables it; Money/DateTime use the Spanish formats', async () => {
    const a = await htmlOf(<AudioButton text="Hola" field="audio_played" />);
    expect(a).toMatch(/class="speak js-only" hidden=""/);
    expect(a).toContain('data-speak="Hola"');
    expect(await htmlOf(<Money centavos={125_050} />)).toContain('Bs 1.250,50');
    expect(await htmlOf(<DateTime at={new Date('2026-10-12T14:32:00Z')} mode="datetime" />)).toContain('12/10/2026');
  });

  it('Card, StatusPage, ErrorPage, Sprite, Csrf, Script', async () => {
    const h = await page((c) => renderPage(c, (
      <div>
        <Card title="Tus datos" icon="shield" href="/s/mis-datos" action="Ver" />
        <StatusPage title="Listo" message="Guardamos tu avance." actionHref="/s/inicio" />
        <ErrorPage message="No encontramos esta página." requestId="req_X" />
        <Sprite name="lock" />
        <form method="post"><Csrf c={c} /></form>
        <Script c={c} src="/static/js/speak.js" />
      </div>)));
    expect(h).toMatch(/<use href="\/static\/icons\.[0-9a-f]{8}\.svg#shield"><\/use>/);
    expect(h).toContain('aria-hidden="true"');
    expect(h).toContain('Código: req_X');
    expect(h).toContain('<input type="hidden" name="_csrf" value="TOKEN123"/>');
    expect(h).toMatch(/<script src="\/static\/js\/speak\.[0-9a-f]{8}\.js" nonce="TESTNONCE" defer="">/);
  });
});

describe('page weight helper on a real page (§10.9)', () => {
  let t: TestPlatform;
  beforeAll(async () => { t = await createTestPlatform({ modules: [], seed: 'none', listeners: [] }); });
  afterAll(() => t.close());

  it('/offline is within every budget', async () => {
    const b = t.browser('web');
    const r = await b.get(ROUTES.web.offline.path);
    const report = await pageWeight({ path: ROUTES.web.offline.path, html: r.text }, async (p) => (await b.get(p)).text, { home: true });
    expect(report.violations).toEqual([]);
    expect(report.requests).toBeLessThanOrEqual(5);
    expect(report.scripts).toBeLessThanOrEqual(2);
    expect(report.thirdParty).toEqual([]);
  });

  it('flags violations (third-party script, fonts, too many scripts)', async () => {
    const html = '<html><head><link rel="stylesheet" href="https://cdn.example/x.css"></head><body><script src="/a.js"></script><script src="/b.js"></script><script src="/c.js"></script><style>@font-face{src:url("/f.woff2")}</style></body></html>';
    const report = await pageWeight({ path: '/x', html }, async () => 'x');
    expect(report.violations.join(' ')).toMatch(/third-party/);
    expect(report.violations.join(' ')).toMatch(/3 <script> tags/);
    expect(report.violations.join(' ')).toMatch(/font files/);
  });
});
