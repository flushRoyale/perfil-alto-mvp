// Cookie names and flags (§6.1, §6.2, §6.5). Every cookie is `__Host-` (Secure, Path=/, no Domain) and HttpOnly;
// browsers accept Secure cookies on http://localhost, so dev keeps the same flags.
import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import type { AppEnv } from '../../contracts/http.ts';

export const COOKIES = {
  /** Borrower session (Lax: WhatsApp links must land with the device recognized), idle 15 min / absolute 12 h. */
  borrowerSession: '__Host-pa_sid',
  /** Device binding secret, 400 days. */
  device: '__Host-pa_dev',
  /** Pre-auth flow (signup, login, recovery) and login-CSRF binding, 2 h. */
  flow: '__Host-pa_flow',
  /** Staff-device marker (signed), 30 days, on the borrower origin. */
  staffDevice: '__Host-pa_staffdev',
  partnerSession: '__Host-pp_sid',
  consoleSession: '__Host-cs_sid',
  /** Pre-auth binding for the org login and invite forms (login CSRF), 10 min. */
  partnerFlow: '__Host-pp_flow',
  consoleFlow: '__Host-cs_flow',
  devtoolsFlow: '__Host-dt_flow',
  /** Display language chosen with the ES / EN toggle (DESIGN §27.7), 400 days. Not a secret. */
  lang: '__Host-pa_lang',
} as const;
export type CookieName = (typeof COOKIES)[keyof typeof COOKIES];

export const DEVICE_COOKIE_MAX_AGE_S = 34_560_000;            // 400 days (§6.1)
export const FLOW_COOKIE_MAX_AGE_S = 2 * 3600;
export const ORG_FLOW_COOKIE_MAX_AGE_S = 10 * 60;
export const STAFF_DEVICE_MAX_AGE_S = 30 * 86_400;

export function readCookie(c: Context<AppEnv>, name: CookieName): string | undefined {
  const v = getCookie(c, name);
  return v === undefined || v === '' ? undefined : v;
}

/** Sets a __Host- cookie (HttpOnly, Secure, Path=/). `maxAgeS` undefined = session cookie. */
export function writeCookie(c: Context<AppEnv>, name: CookieName, value: string, o: { sameSite: 'Lax' | 'Strict'; maxAgeS?: number }): void {
  setCookie(c, name, value, { httpOnly: true, secure: true, path: '/', sameSite: o.sameSite, ...(o.maxAgeS !== undefined ? { maxAge: o.maxAgeS } : {}) });
}

/** `Set-Cookie: <name>=; Max-Age=0` with the same flags. */
export function clearCookie(c: Context<AppEnv>, name: CookieName, sameSite: 'Lax' | 'Strict' = 'Lax'): void {
  setCookie(c, name, '', { httpOnly: true, secure: true, path: '/', sameSite, maxAge: 0 });
}
