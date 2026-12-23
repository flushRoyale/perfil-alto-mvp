// Pre-auth flow cookies (§6.5, §19.3): before a session exists, forms bind their CSRF token to a random flow
// cookie, which prevents login CSRF. The web listener's `__Host-pa_flow` also names the borrower auth flow
// (auth_flows.flow_token_hash = SHA-256 of the cookie value, §4.4.2).
import { randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import type { AppEnv, AppKind } from '../../contracts/http.ts';
import { sha256Hex } from '../crypto/hash.ts';
import { csrfTokenFor } from '../security/csrf.ts';
import { scratch, setScratch } from './context.ts';
import { COOKIES, FLOW_COOKIE_MAX_AGE_S, ORG_FLOW_COOKIE_MAX_AGE_S, readCookie, writeCookie, type CookieName } from './cookies.ts';

export interface FlowCookieSpec { cookie: CookieName; maxAgeS: number; sameSite: 'Lax' | 'Strict' }

export const FLOW_COOKIES: Readonly<Partial<Record<AppKind, FlowCookieSpec>>> = {
  web: { cookie: COOKIES.flow, maxAgeS: FLOW_COOKIE_MAX_AGE_S, sameSite: 'Lax' },
  partner: { cookie: COOKIES.partnerFlow, maxAgeS: ORG_FLOW_COOKIE_MAX_AGE_S, sameSite: 'Strict' },
  console: { cookie: COOKIES.consoleFlow, maxAgeS: ORG_FLOW_COOKIE_MAX_AGE_S, sameSite: 'Strict' },
  devtools: { cookie: COOKIES.devtoolsFlow, maxAgeS: ORG_FLOW_COOKIE_MAX_AGE_S, sameSite: 'Strict' },
};

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The flow token of this request: one set earlier in this request, else the cookie (validated). */
export function flowToken(c: Context<AppEnv>, spec: FlowCookieSpec): string | null {
  const fresh = scratch<string>(c, `flow:${spec.cookie}`);
  if (fresh) return fresh;
  const v = readCookie(c, spec.cookie);
  return v && TOKEN.test(v) ? v : null;
}

export const flowBindingOf = (token: string): string => `flow:${sha256Hex(token)}`;

/** CSRF binding from the flow cookie (null when absent). */
export function flowBinding(c: Context<AppEnv>, spec: FlowCookieSpec): string | null {
  const t = flowToken(c, spec);
  return t ? flowBindingOf(t) : null;
}

/** Sets a new flow cookie (rotation: e.g. at the start of a borrower auth flow). Returns the token. */
export function rotateFlow(c: Context<AppEnv>, spec: FlowCookieSpec, hmac: (d: Buffer) => Buffer): string {
  const token = randomBytes(32).toString('base64url');
  writeCookie(c, spec.cookie, token, { sameSite: spec.sameSite, maxAgeS: spec.maxAgeS });
  setScratch(c, `flow:${spec.cookie}`, token);
  if (!c.var.borrower && !c.var.orgUser) c.set('csrfToken', csrfTokenFor(hmac, flowBindingOf(token)));
  return token;
}

/**
 * Makes sure a pre-auth flow cookie exists and c.var.csrfToken is set (pages with forms before login).
 * A logged-in request keeps its session-bound token.
 */
export function ensureFlow(c: Context<AppEnv>, spec: FlowCookieSpec, hmac: (d: Buffer) => Buffer): string {
  const existing = flowToken(c, spec);
  if (existing) {
    if (!c.var.csrfToken) c.set('csrfToken', csrfTokenFor(hmac, flowBindingOf(existing)));
    return existing;
  }
  return rotateFlow(c, spec, hmac);
}
