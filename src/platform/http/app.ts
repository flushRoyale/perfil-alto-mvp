// createApp(kind) (§19.1): one Hono app per listener with the global part of the middleware chain
//   requestId → hostCheck → secureHeaders → waf-lite → bodyLimit (listener cap) → rateLimit (IP prefix) → language → session
// and the per-route part added by the RouteBuilder: bodyLimit (route) → csrf → route guard → validation → handler.
// The api listener adds its gateway chain (mTLS → IP allowlist → signature → token/consent guard) per API route.
// errorHandler (§19.7) is app.onError; unknown paths get the same 404 page.
import type { Context, MiddlewareHandler } from 'hono';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { AppError } from '../../contracts/errors.ts';
import type { AppEnv, AppKind } from '../../contracts/http.ts';
import type { AlertService, Clock, Logger } from '../../contracts/platform.ts';
import type { PlaneId, RequestId } from '../../contracts/primitives.ts';
import type { RouteBuilder } from '../../contracts/module.ts';
import type { RouteOwner } from '../../contracts/routes.ts';
import { csrfProtection } from '../security/csrf.ts';
import { secureHeaders } from '../security/headers.ts';
import { clientIp } from '../security/net.ts';
import { ipRateLimit, MemoryRateLimiter } from '../security/rateLimit.ts';
import { wafLite } from '../security/wafLite.ts';
import { connInfo } from './context.ts';
import { languageMiddleware } from '../i18n/lang.ts';
import { createErrorHandler } from './errors.tsx';
import { RouteInventory } from './inventory.ts';
import { createRouteBuilder, PayloadTooLargeError, type PageGuards } from './routeBuilder.ts';

/** Largest body a listener accepts before any route-specific limit (§19.8: direct multipart / verificar PDF 5 MB). */
export const LISTENER_BODY_CAP: Readonly<Record<AppKind, number>> = {
  web: 5 * 1024 * 1024 + 64 * 1024, partner: 1024 * 1024 + 8 * 1024, console: 1024 * 1024, api: 64 * 1024, devtools: 1024 * 1024,
};

export class MisdirectedRequestError extends AppError {
  constructor() { super('not_found', 421, 'err.not_found'); this.name = 'MisdirectedRequestError'; }
}

/** The listener's session layer: soft-loads the session (sets c.var.borrower / orgUser / flowId) and binds CSRF. */
export interface SessionLayer {
  middleware: MiddlewareHandler<AppEnv>;
  csrfBinding(c: Context<AppEnv>): string | null;
}

export interface CreateAppOptions {
  kind: AppKind;
  launchMode: 'dev' | 'staging' | 'pilot';
  /** HTTPS on this listener (web listeners: dev:https/staging/pilot; api: always). */
  https: boolean;
  /** Public origin of this listener, resolved per request (port 0 in tests). */
  origin: () => string;
  plane: PlaneId;
  clock: Clock;
  log: Logger;
  requestId: () => RequestId;
  trustProxyCidrs: readonly string[];
  limiter?: MemoryRateLimiter;
  alerts?: Pick<AlertService, 'raise'>;
  /** HMAC with the session key of the plane that owns this listener's sessions (CSRF tokens). */
  csrfHmac?: (data: Buffer) => Buffer;
  session?: SessionLayer;
  guards?: PageGuards;
  rootDir: string;
  /** Paths exempt from CSRF (provider-signed hooks). */
  csrfExempt?: (path: string) => boolean;
}

export interface HttpApp {
  readonly kind: AppKind;
  readonly app: Hono<AppEnv>;
  readonly inventory: RouteInventory;
  /** A RouteBuilder for one owner (module key or 'foundation'). */
  routes(owner: RouteOwner): RouteBuilder;
  /** The client address of a request (socket peer, or behind TRUST_PROXY_CIDRS). */
  clientIp(c: Context<AppEnv>): string;
  /** This listener's CSRF middleware (null on the api listener or without a session key); custom builders reuse it. */
  readonly csrf: MiddlewareHandler<AppEnv> | null;
}

const LOGIN_PATH: Partial<Record<AppKind, string>> = { web: '/entrar', partner: '/entrar', console: '/entrar' };
const NEXT_PATTERN: Partial<Record<AppKind, RegExp>> = { web: /^\/s\/[A-Za-z0-9/_-]*$/, partner: /^\/(p|g)\/[A-Za-z0-9/_-]*$/, console: /^\/c\/[A-Za-z0-9/_-]*$/ };
const HOME_PATH: Partial<Record<AppKind, string>> = { web: '/', partner: '/p/inicio', console: '/c/inicio', devtools: '/' };

export function createApp(o: CreateAppOptions): HttpApp {
  const app = new Hono<AppEnv>();
  const inventory = new RouteInventory();
  const limiter = o.limiter ?? new MemoryRateLimiter(o.clock);
  const ipOf = (c: Context<AppEnv>): string => clientIp(connInfo(c).remoteAddress, c.req.header('x-forwarded-for'), o.trustProxyCidrs);

  // 1. request id, listener kind, request time, plane
  app.use('*', async (c, next) => {
    c.set('requestId', o.requestId());
    c.set('appKind', o.kind);
    c.set('now', o.clock.now());
    c.set('plane', o.plane);
    await next();
  });
  // 2. Host ∈ the configured origin (else 421) - no host-header confusion (§8.5, §19.1)
  app.use('*', async (c, next) => {
    const want = new URL(o.origin()).host.toLowerCase();
    const host = (c.req.header('host') ?? new URL(c.req.url).host).toLowerCase();
    if (host !== want) throw new MisdirectedRequestError();
    await next();
  });
  // 3. headers + CSP nonce; 4. waf-lite; 5. listener-wide body cap; 6. IP-prefix rate limit
  app.use('*', secureHeaders({ kind: o.kind, https: o.https, hsts: o.launchMode === 'dev' ? 'dev' : 'strict' }));
  app.use('*', wafLite());
  app.use('*', bodyLimit({ maxSize: LISTENER_BODY_CAP[o.kind], onError: () => { throw new PayloadTooLargeError(); } }));
  app.use('*', ipRateLimit(limiter, ipOf));
  // 6b. display language (cookie > Accept-Language > es; ?lang= sets it). The api and devtools stay as they are.
  if (o.kind !== 'api' && o.kind !== 'devtools') app.use('*', languageMiddleware());
  // 7. session (soft load; route guards enforce)
  if (o.session) app.use('*', o.session.middleware);

  const csrf = o.kind === 'api' || !o.csrfHmac ? null : csrfProtection({
    hmac: o.csrfHmac, origin: o.origin,
    binding: (c) => o.session?.csrfBinding(c) ?? null,
    ...(o.csrfExempt ? { exempt: o.csrfExempt } : {}),
  });

  const onError = createErrorHandler({
    kind: o.kind, log: o.log, synthetic: o.launchMode !== 'pilot',
    ...(o.alerts ? { alerts: o.alerts } : {}),
    ...(LOGIN_PATH[o.kind] ? { loginPath: LOGIN_PATH[o.kind] as string } : {}),
    ...(NEXT_PATTERN[o.kind] ? { nextPattern: NEXT_PATTERN[o.kind] as RegExp } : {}),
    ...(HOME_PATH[o.kind] ? { homePath: HOME_PATH[o.kind] as string } : {}),
  });
  app.onError(onError);
  app.notFound((c) => onError(new AppError('not_found', 404, 'err.not_found'), c));

  const target = { app, kind: o.kind, inventory, guards: o.guards ?? null, csrf, rootDir: o.rootDir };
  return {
    kind: o.kind, app, inventory,
    routes: (owner) => createRouteBuilder(target, owner),
    clientIp: ipOf,
    csrf,
  };
}
