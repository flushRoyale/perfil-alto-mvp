// Staff-device marker (§6.1, NN-8 field lens): after any partner/console login the browser passes once through
// GET <web>/_marcar-equipo?t=<HMAC token, 60 s, single use>, which sets `__Host-pa_staffdev` (signed, 30 days) on the
// borrower origin. A borrower session on a device carrying a live marker gets staff_marked = true, and consent and
// step-up are refused there. Offboarding revokes the user's markers (§15.7).
import { randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import type { Kms } from '../../../contracts/adapters.ts';
import { AppError } from '../../../contracts/errors.ts';
import type { AppEnv } from '../../../contracts/http.ts';
import type { RouteBuilder } from '../../../contracts/module.ts';
import type { Clock, PlaneHandle, Tx } from '../../../contracts/platform.ts';
import { ROUTES } from '../../../contracts/routes.ts';
import type { Uuid } from '../../../contracts/primitives.ts';
import { safeEqual, sha256 } from '../../crypto/hash.ts';
import { sql } from '../../db/sql.ts';
import { COOKIES, STAFF_DEVICE_MAX_AGE_S, readCookie, writeCookie } from '../../http/cookies.ts';

export const STAFF_TOKEN_TTL_MS = 60_000;
export const STAFF_MARKER_DAYS = 30;

const mac = (kms: Kms, label: string, data: string): string => kms.hmac('session', Buffer.from(`${label}|${data}`, 'utf8')).subarray(0, 24).toString('base64url');

/** Token for the one-time redirect after an org login (signed with the web plane's session key). */
export function issueStaffMarkerToken(kms: Kms, clock: Clock, orgUserId: string): string {
  const payload = Buffer.from(JSON.stringify({ u: orgUserId, exp: clock.now().getTime() + STAFF_TOKEN_TTL_MS, n: randomBytes(12).toString('base64url') })).toString('base64url');
  return `${payload}.${mac(kms, 'staffmark', payload)}`;
}

/** Verifies a token; returns the org user id and the nonce, or null (bad signature, expired, malformed). */
export function verifyStaffMarkerToken(kms: Kms, clock: Clock, token: string): { orgUserId: string; nonce: string } | null {
  const [payload, sig] = token.split('.');
  if (!payload || !sig || !/^[A-Za-z0-9_-]{10,400}$/.test(payload)) return null;
  if (!safeEqual(Buffer.from(sig), Buffer.from(mac(kms, 'staffmark', payload)))) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { u?: unknown; exp?: unknown; n?: unknown };
    if (typeof p.u !== 'string' || typeof p.exp !== 'number' || typeof p.n !== 'string') return null;
    if (p.exp < clock.now().getTime()) return null;
    return { orgUserId: p.u, nonce: p.n };
  } catch {
    return null;
  }
}

/** The marker secret of this browser when its cookie is validly signed. */
export function staffMarkerSecret(c: Context<AppEnv>, kms: Kms): string | null {
  const v = readCookie(c, COOKIES.staffDevice);
  if (!v) return null;
  const [secret, sig] = v.split('.');
  if (!secret || !sig || !/^[A-Za-z0-9_-]{43}$/.test(secret)) return null;
  return safeEqual(Buffer.from(sig), Buffer.from(mac(kms, 'staffdev', secret))) ? secret : null;
}

/** True when the cookie names a live marker row (app_auth may read staff_device_markers). */
export async function hasLiveStaffMarker(tx: Tx, secret: string | null, now: Date): Promise<boolean> {
  if (!secret) return false;
  const r = await tx.maybeOne(sql`SELECT 1 AS x FROM staff_device_markers WHERE marker_hash = ${sha256(secret)} AND revoked_at IS NULL AND expires_at > ${now}`);
  return r !== null;
}

export interface StaffMarkerDeps { plane: () => PlaneHandle; kms: () => Kms; clock: Clock; ids: { uuid(): Uuid }; origins: { partner: string; console: string } }

/** GET /_marcar-equipo?t=…&next=<partner|console URL>: sets the marker cookie, then 303 back to the org app. */
export function registerStaffMarkerRoute(r: RouteBuilder, d: StaffMarkerDeps): void {
  const used = new Map<string, number>();                        // single use: nonce → expiry (one process)
  r.get(ROUTES.web.staffMarker, { guard: 'public' }, async (c) => {
    const now = d.clock.now().getTime();
    for (const [n, exp] of used) if (exp < now) used.delete(n);
    const tok = verifyStaffMarkerToken(d.kms(), d.clock, c.req.query('t') ?? '');
    if (!tok || used.has(tok.nonce)) throw new AppError('not_found', 404, 'err.not_found');
    used.set(tok.nonce, now + STAFF_TOKEN_TTL_MS);
    const secret = randomBytes(32).toString('base64url');
    await d.plane().db.withRole('app_system', { request_id: c.var.requestId, job: 'auth.staff_marker' }, (tx) => tx.execute(sql`
      INSERT INTO staff_device_markers (id, marker_hash, org_user_id, created_at, expires_at)
      VALUES (${d.ids.uuid()}, ${sha256(secret)}, ${tok.orgUserId}, ${new Date(now)}, ${new Date(now + STAFF_MARKER_DAYS * 86_400_000)})`));
    writeCookie(c, COOKIES.staffDevice, `${secret}.${mac(d.kms(), 'staffdev', secret)}`, { sameSite: 'Lax', maxAgeS: STAFF_DEVICE_MAX_AGE_S });
    const next = c.req.query('next') ?? '';
    const ok = [d.origins.partner, d.origins.console].some((o) => next.startsWith(`${o}/`)) && /^[A-Za-z0-9:/._?=&%-]{1,300}$/.test(next);
    return c.redirect(ok ? next : '/', 303);
  });
}
