// Response headers (§19.2) and the per-response CSP nonce (§19.1 secureHeaders). Applied to every listener by
// createApp(kind); a handler that sets its own Content-Security-Policy (sandboxed display copies) or Cache-Control
// (hashed static files) keeps it.
import type { MiddlewareHandler } from 'hono';
import type { AppEnv, AppKind } from '../../contracts/http.ts';
import {
  HSTS_DEV, HSTS_STRICT, PERMISSIONS_POLICY, PERMISSIONS_POLICY_CAMERA, htmlCsp, newNonce,
} from './csp.ts';

export interface SecureHeadersOptions {
  kind: AppKind;
  /** HTTPS listener (HSTS on every response). The api listener is always HTTPS. */
  https: boolean;
  /** 'strict' (staging/pilot) or 'dev' (`npm run dev:https`, max-age=300). */
  hsts: 'strict' | 'dev';
}

const NO_STORE_WEB = /^\/(s(\/|$)|r\/|verificar|crear|entrar|recuperar|salir|_marcar-equipo|hooks\/)/;
const CAMERA_PAGES = /^\/(s\/registro\/|recuperar\/verificacion(\/|$))/;
const STATIC_PATH = /^\/(static\/|sw\.js$|manifest\.webmanifest$)/;

/** True when the response for this listener + path must carry `Cache-Control: no-store` (§19.2, §9.11, §15.2). */
export function mustNotStore(kind: AppKind, path: string): boolean {
  if (kind === 'web') return NO_STORE_WEB.test(path);
  return !STATIC_PATH.test(path);                                    // partner, console, api, devtools: every page
}

function setHeader(res: Response, name: string, value: string): void {
  res.headers.set(name, value);
}

export function secureHeaders(o: SecureHeadersOptions): MiddlewareHandler<AppEnv> {
  const https = o.kind === 'api' ? true : o.https;
  return async (c, next) => {
    const nonce = newNonce();
    c.set('nonce', nonce);
    await next();
    let res = c.res;
    try {
      res.headers.delete('x-powered-by');
    } catch {
      // immutable headers (a Response passed through from elsewhere): copy it once
      res = new Response(res.body, res);
      c.res = res;
    }
    res.headers.delete('server');
    res.headers.delete('x-powered-by');
    setHeader(res, 'X-Content-Type-Options', 'nosniff');
    setHeader(res, 'Referrer-Policy', 'no-referrer');
    if (https) setHeader(res, 'Strict-Transport-Security', o.hsts === 'strict' ? HSTS_STRICT : HSTS_DEV);
    const path = c.req.path;
    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    const isHtml = type.startsWith('text/html');
    if (isHtml || STATIC_PATH.test(path)) {
      setHeader(res, 'Cross-Origin-Opener-Policy', 'same-origin');
      setHeader(res, 'Cross-Origin-Resource-Policy', 'same-origin');
      setHeader(res, 'Cross-Origin-Embedder-Policy', 'require-corp');
    }
    if (isHtml) {
      if (!res.headers.has('content-security-policy')) setHeader(res, 'Content-Security-Policy', htmlCsp(nonce, { https }));
      setHeader(res, 'X-Frame-Options', 'DENY');
      setHeader(res, 'Permissions-Policy', o.kind === 'web' && CAMERA_PAGES.test(path) ? PERMISSIONS_POLICY_CAMERA : PERMISSIONS_POLICY);
    }
    if (mustNotStore(o.kind, path)) setHeader(res, 'Cache-Control', 'no-store');
  };
}
