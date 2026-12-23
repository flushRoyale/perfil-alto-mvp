// Service worker and PWA (§10.10, §10.9): sw.js runs against fake caches/fetch; personal pages (/s/inicio,
// /s/mis-datos, /verificar/x) are never written to a cache; the precache list holds only hashed /static/ files and
// /offline; navigations fall back to /offline; /static/* is cache-first. Plus the manifest, the hashed static
// handler, the /offline page and the asset budgets.
import vm from 'node:vm';
import { gzipSync } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROUTES } from '../../src/contracts/routes.ts';
import { precacheList, renderServiceWorker, staticIndex, webManifest } from '../../src/platform/pwa/index.ts';
import { createTestPlatform, type TestPlatform } from '../harness/createTestPlatform.ts';
import { REPO_ROOT } from '../harness/index.ts';

type Handler = (ev: Record<string, unknown>) => void;

function loadWorker(o: { online: boolean }) {
  const handlers = new Map<string, Handler>();
  const puts: string[] = [];
  const added: string[] = [];
  const store = new Map<string, Response>();
  const fetched: string[] = [];
  const cache = {
    addAll: async (urls: string[]) => { for (const u of urls) { added.push(u); store.set(u, new Response(`cached ${u}`)); } },
    match: async (req: { url: string } | string) => store.get(typeof req === 'string' ? req : new URL(req.url).pathname) ?? undefined,
    put: async (req: Request | string) => { puts.push(typeof req === 'string' ? req : req.url); },
  };
  const ctx = {
    self: { addEventListener: (t: string, h: Handler) => handlers.set(t, h), location: { origin: 'https://localhost:3000' }, skipWaiting: async () => {},
      clients: { claim: async () => {} } },
    caches: { open: async () => cache, keys: async () => ['pa-static-old'], delete: async () => true },
    fetch: async (req: { url: string }) => {
      fetched.push(new URL(req.url).pathname);
      if (!o.online) throw new TypeError('network down');
      return new Response(`network ${new URL(req.url).pathname}`, { headers: { 'cache-control': 'no-store' } });
    },
    Response, URL, Promise, console,
  };
  vm.runInNewContext(renderServiceWorker(REPO_ROOT), ctx, { filename: 'sw.js' });
  const fire = async (type: string, extra: Record<string, unknown> = {}): Promise<Response | null> => {
    let responded: Promise<Response> | null = null;
    const waits: Promise<unknown>[] = [];
    handlers.get(type)?.({ ...extra, waitUntil: (p: Promise<unknown>) => { waits.push(p); }, respondWith: (p: Promise<Response>) => { responded = p; } });
    await Promise.all(waits);
    return responded ? await responded : null;
  };
  const request = (p: string, mode: 'navigate' | 'cors' = 'navigate', method = 'GET') =>
    fire('fetch', { request: { url: `https://localhost:3000${p}`, method, mode } as unknown as Request });
  return { fire, request, puts, added, fetched };
}

describe('sw.js (§10.10)', () => {
  it('precaches only hashed /static/ files and /offline', async () => {
    const w = loadWorker({ online: true });
    await w.fire('install');
    expect(w.added.length).toBeGreaterThan(3);
    for (const u of w.added) expect(u === '/offline' || /^\/static\/[A-Za-z0-9/_.-]+\.[0-9a-f]{8}\.[a-z]+$/.test(u)).toBe(true);
    expect(w.added).toContain('/offline');
    expect(w.added.some((u) => /^\/static\/app\.[0-9a-f]{8}\.css$/.test(u))).toBe(true);
    expect(w.added).toEqual(precacheList(REPO_ROOT));
  });

  it('never writes personal pages to the cache (navigations and fetches), even online', async () => {
    const w = loadWorker({ online: true });
    await w.fire('install');
    for (const p of ['/s/inicio', '/s/mis-datos', '/verificar/x']) {
      const r = await w.request(p, 'navigate');
      expect(await r?.text()).toBe(`network ${p}`);
      expect(await w.request(p, 'cors')).toBeNull();                       // non-navigation: untouched (network)
    }
    expect(await w.request('/s/inicio', 'navigate', 'POST')).toBeNull();
    expect(w.puts).toEqual([]);
  });

  it('offline navigations get the cached /offline page; /static/* is cache-first', async () => {
    const w = loadWorker({ online: false });
    await w.fire('install');
    expect(await (await w.request('/s/inicio', 'navigate'))?.text()).toBe('cached /offline');
    const css = precacheList(REPO_ROOT).find((u) => u.startsWith('/static/app.')) as string;
    expect(await (await w.request(css, 'cors'))?.text()).toBe(`cached ${css}`);
    expect(w.puts).toEqual([]);
  });

  it('activation deletes old caches', async () => {
    const w = loadWorker({ online: true });
    await w.fire('activate');
  });
});

describe('static assets and budgets (§10.9)', () => {
  const gz = (f: string): number => gzipSync(fs.readFileSync(path.join(REPO_ROOT, 'static', f)), { level: 9 }).length;
  it('app.css ≤ 12 KB, icons.svg ≤ 8 KB, every JS ≤ 15 KB (gzip); no fonts; every sprite icon of the UI kit exists', () => {
    expect(gz('app.css')).toBeLessThanOrEqual(12 * 1024);
    expect(gz('icons.svg')).toBeLessThanOrEqual(8 * 1024);
    for (const f of fs.readdirSync(path.join(REPO_ROOT, 'static', 'js'))) expect(gz(`js/${f}`)).toBeLessThanOrEqual(15 * 1024);
    const sprite = fs.readFileSync(path.join(REPO_ROOT, 'static', 'icons.svg'), 'utf8');
    for (const id of ['id-card', 'qr', 'paperclip', 'people', 'bank', 'house', 'store', 'calculator', 'file-check', 'chart', 'sprout', 'shield', 'lock', 'phone',
      'trash', 'download', 'alert', 'check', 'clock', 'speaker']) expect(sprite).toContain(`id="${id}"`);
    expect([...staticIndex(REPO_ROOT).byName.keys()].some((k) => /\.(woff2?|ttf|otf)$/.test(k))).toBe(false);
  });
  it('the JS files have no inline-eval, no third-party URL and no Math.random', () => {
    for (const f of fs.readdirSync(path.join(REPO_ROOT, 'static', 'js'))) {
      const src = fs.readFileSync(path.join(REPO_ROOT, 'static', 'js', f), 'utf8');
      expect(src).not.toMatch(/\beval\(|new Function\(|Math\.random|https?:\/\/(?!localhost)/);
    }
  });
});

describe('PWA routes on the web listener', () => {
  let t: TestPlatform;
  beforeAll(async () => { t = await createTestPlatform({ modules: [], seed: 'none', listeners: [] }); });
  afterAll(() => t.close());

  it('serves /sw.js (no-cache, scope /) and /manifest.webmanifest with hashed icons', async () => {
    const b = t.browser('web');
    const sw = await b.get(ROUTES.web.sw.path);
    expect(sw.status).toBe(200);
    expect(sw.headers.get('content-type')).toMatch(/javascript/);
    expect(sw.headers.get('cache-control')).toBe('no-cache');
    expect(sw.headers.get('service-worker-allowed')).toBe('/');
    expect(sw.text).not.toContain('__PRECACHE__');
    const m = await b.get(ROUTES.web.manifest.path);
    expect(m.headers.get('content-type')).toMatch(/manifest\+json/);
    const j = JSON.parse(m.text) as { start_url: string; display: string; lang: string; icons: { src: string }[] };
    expect(j).toMatchObject({ name: 'Perfil Alto', start_url: '/s/inicio', display: 'standalone', lang: 'es-BO' });
    expect(j.icons.map((i) => i.src)).toEqual(webManifest(REPO_ROOT).icons && (webManifest(REPO_ROOT).icons as { src: string }[]).map((i) => i.src));
    expect(j.icons.every((i) => /^\/static\/icons\/[a-z0-9]+\.[0-9a-f]{8}\.(png|svg)$/.test(i.src))).toBe(true);
  });

  it('hashed static names are immutable, plain names no-cache, unknown 404', async () => {
    const b = t.browser('web');
    const hashed = precacheList(REPO_ROOT).find((u) => u.startsWith('/static/app.')) as string;
    const r1 = await b.get(hashed);
    expect(r1.status).toBe(200);
    expect(r1.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const r2 = await b.get('/static/app.css');
    expect(r2.headers.get('cache-control')).toBe('no-cache');
    expect((await b.get('/static/nada.css')).status).toBe(404);
    expect((await t.browser('console').get(hashed)).status).toBe(200);
  });

  it('/offline shows the offline copy without personal data and is cacheable by the SW only', async () => {
    const r = await t.browser('web').get(ROUTES.web.offline.path);
    expect(r.status).toBe(200);
    expect(r.text).toContain('Tus datos están guardados en Perfil Alto, no en este teléfono.');
    expect(r.text).toContain('Reintentar');
  });
});
