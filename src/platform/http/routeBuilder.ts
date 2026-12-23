// RouteBuilder (§20.1): the only way modules (and foundation pages) register page routes. It checks the route
// constant (app + owner), records the route inventory, and wraps every route in the per-route part of the §19.1
// chain: bodyLimit → csrf → route guard → validation → handlers.
import fs from 'node:fs';
import path from 'node:path';
import type { Hono, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { AppError } from '../../contracts/errors.ts';
import type { AppEnv, AppKind, PageRouteMeta } from '../../contracts/http.ts';
import type { RouteBuilder } from '../../contracts/module.ts';
import type { RouteDef, RouteOwner } from '../../contracts/routes.ts';
import type { Permission } from '../../contracts/vocab.ts';
import { sha256Hex } from '../crypto/hash.ts';
import { checkJsonLimits, type Schema } from '../validation/index.ts';
import { BOT_TOKEN_FIELD, HONEYPOT_FIELD, POW_FIELD } from '../security/botGuard.ts';
import { CSRF_FIELD } from '../security/csrf.ts';
import { setValidated } from './context.ts';
import { RouteInventory, RouteRegistrationError, isRouteConstant, type HttpMethod } from './inventory.ts';

export const DEFAULT_FORM_LIMIT = 16_384;                   // §19.8 forms

/** Guard middlewares per PageRouteMeta.guard (provided by the listener's auth layer). */
export interface PageGuards {
  preAuth(): MiddlewareHandler<AppEnv>;
  borrower(): MiddlewareHandler<AppEnv>;
  borrowerConsentCapable(): MiddlewareHandler<AppEnv>[];
  org(permission: Permission): MiddlewareHandler<AppEnv>;
}

export class PayloadTooLargeError extends AppError {
  constructor() { super('payload_too_large', 413, 'err.payload_too_large'); this.name = 'PayloadTooLargeError'; }
}

/** Platform form fields removed before the body schema runs. */
const PLATFORM_FIELDS = new Set([CSRF_FIELD, BOT_TOKEN_FIELD, HONEYPOT_FIELD, POW_FIELD]);

const asSchema = (s: unknown, what: string): Schema<unknown> | null => {
  if (s === undefined) return null;
  if (!s || typeof (s as Schema<unknown>).parse !== 'function') throw new RouteRegistrationError(`${what} schema must be a v.* schema`);
  return s as Schema<unknown>;
};

/** Parses form or JSON bodies (JSON limits §19.4), strips platform fields, runs the schemas and stores the result. */
export function validationMiddleware(meta: PageRouteMeta, routePath: string): MiddlewareHandler<AppEnv> {
  const ps = asSchema(meta.schema?.params, `${routePath} params`);
  const qs = asSchema(meta.schema?.query, `${routePath} query`);
  const bs = asSchema(meta.schema?.body, `${routePath} body`);
  return async (c, next) => {
    const params = ps ? (ps.parse(c.req.param()) as Record<string, unknown>) : (c.req.param() as Record<string, unknown>);
    const query = qs ? (qs.parse(c.req.query()) as Record<string, unknown>) : {};
    let body: unknown;
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const type = (c.req.header('content-type') ?? '').toLowerCase();
      if (type.startsWith('application/json')) {
        let raw: unknown;
        try { raw = await c.req.json(); } catch { throw new AppError('validation.failed', 400, 'err.validation.failed'); }
        checkJsonLimits(raw);
        body = raw;
      } else if (type.startsWith('application/x-www-form-urlencoded') || type.startsWith('multipart/form-data')) {
        const form = await c.req.parseBody();
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(form)) if (!PLATFORM_FIELDS.has(k)) out[k] = v;
        body = out;
      }
      if (bs) body = bs.parse(body ?? {});
    }
    setValidated(c, { params, query, body });
    await next();
  };
}

export interface RouteBuilderTarget {
  app: Hono<AppEnv>;
  kind: AppKind;
  inventory: RouteInventory;
  guards: PageGuards | null;
  /** CSRF middleware of this listener (sets c.var.csrfToken, verifies unsafe methods); null on the api listener. */
  csrf: MiddlewareHandler<AppEnv> | null;
  /** Root of the repository (module static dirs). */
  rootDir: string;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.opus': 'audio/ogg', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.webp': 'image/webp', '.txt': 'text/plain; charset=utf-8',
};

/** name.ext → name.<8 hex>.ext of each file of a module's static dir (content-hash cache busting). */
const STATIC_INDEX = new Map<string, Map<string, { file: string; hashed: string }>>();

/** The hashed public path of a module static file, e.g. staticPath('consent', 'audio/x.opus'). */
export function staticPath(key: string, file: string): string {
  const e = STATIC_INDEX.get(key)?.get(file);
  return e ? `/static/m/${key}/${e.hashed}` : `/static/m/${key}/${file}`;
}

function indexStaticDir(dir: string): Map<string, { file: string; hashed: string }> {
  const out = new Map<string, { file: string; hashed: string }>();
  const walk = (d: string, rel: string): void => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full, r);
      else if (ent.isFile() && /^[A-Za-z0-9._/-]+$/.test(r)) {
        const ext = path.extname(r);
        const h = sha256Hex(fs.readFileSync(full)).slice(0, 8);
        out.set(r, { file: full, hashed: `${r.slice(0, r.length - ext.length)}.${h}${ext}` });
      }
    }
  };
  if (fs.existsSync(dir)) walk(dir, '');
  return out;
}

type OnFn = (method: string, path: string, ...handlers: MiddlewareHandler<AppEnv>[]) => unknown;
/** Registers a handler chain (Hono's typed overloads do not accept a spread array). */
export function mount(app: Hono<AppEnv>, method: HttpMethod, routePath: string, handlers: MiddlewareHandler<AppEnv>[]): void {
  (app.on as unknown as OnFn).call(app, method, routePath, ...handlers);
}

/** A RouteBuilder bound to one owner (module key or 'foundation') on one listener. */
export function createRouteBuilder(t: RouteBuilderTarget, owner: RouteOwner): RouteBuilder {
  const add = (method: HttpMethod, route: RouteDef, meta: PageRouteMeta, handlers: MiddlewareHandler<AppEnv>[]): void => {
    if (route.app !== t.kind) throw new RouteRegistrationError(`${route.path} belongs to the ${route.app} listener, not ${t.kind}`);
    if (route.owner !== owner) throw new RouteRegistrationError(`${route.path} is owned by ${route.owner}, not ${owner}`);
    if (!isRouteConstant(t.kind, route.path)) throw new RouteRegistrationError(`${route.path} is not a ROUTES constant`);
    if (meta.guard === 'org' && !meta.permission) throw new RouteRegistrationError(`${route.path}: guard 'org' needs a permission`);
    if (handlers.length === 0) throw new RouteRegistrationError(`${route.path}: no handler`);
    if (!t.guards && meta.guard !== 'public') throw new RouteRegistrationError(`${route.path}: the ${t.kind} listener has no guards`);
    const limit = meta.bodyLimitBytes ?? DEFAULT_FORM_LIMIT;
    t.inventory.add({
      app: t.kind, method, path: route.path, owner, guard: meta.guard,
      ...(meta.permission ? { permission: meta.permission } : {}), ...(meta.audit ? { audit: meta.audit } : {}),
      ...(method === 'GET' || method === 'HEAD' ? {} : { bodyLimitBytes: limit }),
    });
    const chain: MiddlewareHandler<AppEnv>[] = [];
    if (method !== 'GET' && method !== 'HEAD') chain.push(bodyLimit({ maxSize: limit, onError: () => { throw new PayloadTooLargeError(); } }));
    if (t.csrf) chain.push(t.csrf);
    const g = t.guards;
    if (g) {
      if (meta.guard === 'pre_auth') chain.push(g.preAuth());
      else if (meta.guard === 'borrower') chain.push(g.borrower());
      else if (meta.guard === 'borrower_consent_capable') chain.push(...g.borrowerConsentCapable());
      else if (meta.guard === 'org') chain.push(g.org(meta.permission as Permission));
    }
    chain.push(validationMiddleware(meta, route.path));
    mount(t.app, method, route.path, [...chain, ...handlers]);
  };

  return {
    get: (route, meta, ...h) => add('GET', route, meta, h),
    post: (route, meta, ...h) => add('POST', route, meta, h),
    patch: (route, meta, ...h) => add('PATCH', route, meta, h),
    head: (route, meta, ...h) => add('HEAD', route, meta, h),
    static() {
      if (owner === 'foundation') throw new RouteRegistrationError('foundation static files are served by the static handler');
      const dir = path.join(t.rootDir, 'src', 'modules', owner, 'static');
      const index = indexStaticDir(dir);
      STATIC_INDEX.set(owner, index);
      const byHashed = new Map([...index.values()].map((e) => [e.hashed, e]));
      const prefix = `/static/m/${owner}/`;
      t.inventory.add({ app: t.kind, method: 'GET', path: `${prefix}*`, owner, guard: 'static' });
      t.app.get(`${prefix}*`, async (c) => {
        const rel = c.req.path.slice(prefix.length);
        const hashed = byHashed.get(rel);
        const plain = index.get(rel);
        const e = hashed ?? plain;
        if (!e) throw new AppError('not_found', 404, 'err.not_found');
        const ext = path.extname(e.file);
        return new Response(new Uint8Array(fs.readFileSync(e.file)), {
          status: 200,
          headers: {
            'content-type': CONTENT_TYPES[ext] ?? 'application/octet-stream',
            'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
          },
        });
      });
    },
  };
}
