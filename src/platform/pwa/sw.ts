// Service worker and web manifest (§10.10). static/sw.js is a template: `__PRECACHE__` becomes the JSON list of the
// hashed /static/ assets plus /offline, and `__VERSION__` the build hash (cache name). Nothing else is ever cached:
// navigations are network-only with the cached /offline as fallback; /static/* is cache-first; everything else is
// network-only and never written to the cache.
import fs from 'node:fs';
import path from 'node:path';
import { staticIndex } from './static.ts';

export const OFFLINE_PATH = '/offline';

/** The precache list: hashed app.css, icons.svg, js/*.js, icons/* — and /offline. */
export function precacheList(rootDir: string): string[] {
  const idx = staticIndex(rootDir);
  const urls = [...idx.byName.values()]
    .filter((e) => e.rel === 'app.css' || e.rel === 'icons.svg' || /^js\/[A-Za-z0-9_-]+\.js$/.test(e.rel) || /^icons\/[A-Za-z0-9_.-]+$/.test(e.rel))
    .map((e) => `/static/${e.hashed}`)
    .sort();
  return [...urls, OFFLINE_PATH];
}

/** static/sw.js with the precache list and version injected. */
export function renderServiceWorker(rootDir: string): string {
  const file = path.join(rootDir, 'static', 'sw.js');
  const src = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : 'self.addEventListener("fetch", () => {});';
  const idx = staticIndex(rootDir);
  return src.replace("'__PRECACHE__'", JSON.stringify(precacheList(rootDir))).replace("'__VERSION__'", JSON.stringify(idx.version));
}

/** manifest.webmanifest (§10.10): static/manifest.webmanifest with each icon `src` replaced by its hashed /static/ URL. */
export function webManifest(rootDir: string): Record<string, unknown> {
  const idx = staticIndex(rootDir);
  const file = path.join(rootDir, 'static', 'manifest.webmanifest');
  const base = (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {
    name: 'Perfil Alto', short_name: 'Perfil Alto', start_url: '/s/inicio', scope: '/', display: 'standalone', lang: 'es-BO',
    background_color: '#ffffff', theme_color: '#0b5d4b', icons: [],
  }) as Record<string, unknown> & { icons?: { src: string }[] };
  const icons = (base.icons ?? []).flatMap((i) => {
    const e = idx.byName.get(i.src.replace(/^\/?(static\/)?/, ''));
    return e ? [{ ...i, src: `/static/${e.hashed}` }] : [];
  });
  return { ...base, icons };
}
