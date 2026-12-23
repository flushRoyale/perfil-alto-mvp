// Foundation static files (static/**, §2.3 item 6, §10.9-10.10): served at /static/<file> on every HTML listener,
// under a content-hash name (`app.<8 hex>.css`, `public, max-age=31536000, immutable`) and under the plain name
// (`no-cache`, for old links). Layouts reference the hashed names through assetPath(); the service worker precaches
// exactly the hashed /static/ files plus /offline.
import fs from 'node:fs';
import path from 'node:path';
import type { Context } from 'hono';
import { AppError } from '../../contracts/errors.ts';
import type { AppEnv } from '../../contracts/http.ts';
import { sha256Hex } from '../crypto/hash.ts';

export const STATIC_CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.ico': 'image/x-icon',
};

export interface StaticEntry { rel: string; hashed: string; file: string; bytes: Buffer; contentType: string }

export interface StaticIndex {
  /** By plain relative name ('app.css', 'js/poll.js', 'icons/192.png'). */
  byName: ReadonlyMap<string, StaticEntry>;
  byHashed: ReadonlyMap<string, StaticEntry>;
  /** Build hash of the whole static set (service-worker cache version). */
  version: string;
}

const cache = new Map<string, StaticIndex>();

/** Indexes <rootDir>/static (sw.js and the manifest are served at the root, not under /static). */
export function staticIndex(rootDir: string, o: { refresh?: boolean } = {}): StaticIndex {
  const dir = path.join(rootDir, 'static');
  const hit = cache.get(dir);
  if (hit && !o.refresh) return hit;
  const byName = new Map<string, StaticEntry>();
  const walk = (d: string, rel: string): void => {
    if (!fs.existsSync(d)) return;
    for (const ent of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) { walk(full, r); continue; }
      if (!ent.isFile() || !/^[A-Za-z0-9._/-]+$/.test(r) || r === 'sw.js' || r.endsWith('.md')) continue;
      const ext = path.extname(r);
      const bytes = fs.readFileSync(full);
      const h = sha256Hex(bytes).slice(0, 8);
      byName.set(r, { rel: r, hashed: `${r.slice(0, r.length - ext.length)}.${h}${ext}`, file: full, bytes, contentType: STATIC_CONTENT_TYPES[ext] ?? 'application/octet-stream' });
    }
  };
  walk(dir, '');
  const byHashed = new Map([...byName.values()].map((e) => [e.hashed, e]));
  const version = sha256Hex([...byName.values()].map((e) => e.hashed).join('\n')).slice(0, 12);
  const idx: StaticIndex = { byName, byHashed, version };
  cache.set(dir, idx);
  return idx;
}

/** The public URL of a foundation static file (hashed when it exists): assetPath(root, 'app.css') → '/static/app.1a2b3c4d.css'. */
export function assetPath(rootDir: string, rel: string): string {
  const e = staticIndex(rootDir).byName.get(rel);
  return e ? `/static/${e.hashed}` : `/static/${rel}`;
}

/** GET /static/* handler. */
export function serveStatic(rootDir: string) {
  return (c: Context<AppEnv>): Response => {
    const rel = c.req.path.replace(/^\/static\//, '');
    const idx = staticIndex(rootDir);
    const hashed = idx.byHashed.get(rel);
    const e = hashed ?? idx.byName.get(rel);
    if (!e) throw new AppError('not_found', 404, 'err.not_found');
    return new Response(new Uint8Array(e.bytes), {
      status: 200,
      headers: { 'content-type': e.contentType, 'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache' },
    });
  };
}
