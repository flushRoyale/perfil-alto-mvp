// CSRF (§6.5, §19.3): three layers on every POST/PUT/PATCH/DELETE of web, partner and console:
//  (1) synchronizer token = HMAC(session key, <binding> ‖ 'csrf') in the hidden `_csrf` field or `X-CSRF-Token`,
//      bound to the session id, or - before login - to the pre-auth flow cookie (login CSRF);
//  (2) `Origin`, when present, must equal the listener origin - except the opaque `Origin: null`, which browsers send on
//      form-submission navigations of our own pages because every page has `Referrer-Policy: no-referrer` (§19.2;
//      Fetch "serialize a request origin"). `null` is accepted ONLY with `Sec-Fetch-Site: same-origin`: a sandboxed or
//      cross-site context also sends `null`, but never with same-origin, and the token layer still applies;
//  (3) `Sec-Fetch-Site`, when present, must be `same-origin` or `none`.
// GET never mutates. The API has no ambient credentials, so no CSRF there.
import type { Context, MiddlewareHandler } from 'hono';
import { AppError } from '../../contracts/errors.ts';
import type { AppEnv } from '../../contracts/http.ts';
import { safeEqual } from '../crypto/hash.ts';

export const CSRF_FIELD = '_csrf';
export const CSRF_HEADER = 'x-csrf-token';
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export class CsrfError extends AppError {
  constructor(readonly layer: 'token' | 'origin' | 'fetch_site') {
    super('csrf.invalid', 403, 'err.csrf.invalid', { layer });
    this.name = 'CsrfError';
  }
}

/** Token for a binding ('sid:<session id>' or 'flow:<sha256 hex of the flow cookie>'). */
export function csrfTokenFor(hmac: (data: Buffer) => Buffer, binding: string): string {
  return hmac(Buffer.from(`${binding}\u0000csrf`, 'utf8')).subarray(0, 24).toString('base64url');
}

export interface CsrfOptions {
  /** HMAC with the plane's `session` key (§6.5). */
  hmac: (data: Buffer) => Buffer;
  /** Listener origin (resolved per request, so tests on port 0 work). */
  origin: () => string;
  /** The binding of this request (session or pre-auth flow); null when it has neither. */
  binding: (c: Context<AppEnv>) => string | null;
  /** Paths that skip CSRF (provider-signed webhooks such as /hooks/*). */
  exempt?: (path: string) => boolean;
}

/** Reads the submitted token: header first, else the `_csrf` form field (urlencoded or multipart). */
async function submittedToken(c: Context<AppEnv>): Promise<string | null> {
  const h = c.req.header(CSRF_HEADER);
  if (h) return h;
  const type = (c.req.header('content-type') ?? '').toLowerCase();
  if (type.startsWith('application/x-www-form-urlencoded') || type.startsWith('multipart/form-data')) {
    const body = await c.req.parseBody();
    const v = body[CSRF_FIELD];
    return typeof v === 'string' ? v : null;
  }
  return null;
}

/** Sets c.var.csrfToken for pages and verifies the three layers on unsafe methods. */
export function csrfProtection(o: CsrfOptions): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const binding = o.binding(c);
    if (binding) c.set('csrfToken', csrfTokenFor(o.hmac, binding));
    if (UNSAFE.has(c.req.method) && !(o.exempt?.(c.req.path) ?? false)) {
      const origin = c.req.header('origin');
      const site = c.req.header('sec-fetch-site');
      if (origin === 'null') { if (site !== 'same-origin') throw new CsrfError('origin'); }
      else if (origin !== undefined && origin !== o.origin()) throw new CsrfError('origin');
      if (site !== undefined && site !== 'same-origin' && site !== 'none') throw new CsrfError('fetch_site');
      const want = c.var.csrfToken;
      const got = await submittedToken(c);
      if (!want || !got || !safeEqual(Buffer.from(got), Buffer.from(want))) throw new CsrfError('token');
    }
    await next();
  };
}
