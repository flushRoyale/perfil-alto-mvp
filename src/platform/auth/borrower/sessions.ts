// Borrower devices and sessions (§6.1, §5.7, §19.3):
//  - `__Host-pa_dev`: 32 random bytes set on the first visit (400 d); borrower_devices.device_hash = HMAC(device key, secret);
//  - `__Host-pa_sid`: 256-bit token, SHA-256 in borrower_sessions; idle 15 min, absolute 12 h; rotated at login;
//  - a session is valid only with its device row (trusted or cooling_off, not revoked) matching this browser's device
//    cookie, the same UA family (a change kills the session and raises A05-b), and a live borrower;
//  - consent capability is time-based (consent_capable_at); `cooling_off` flips to `trusted` for display only.
import { randomBytes } from 'node:crypto';
import type { Context } from 'hono';
import type { AppEnv, BorrowerCtx } from '../../../contracts/http.ts';
import type { Tx } from '../../../contracts/platform.ts';
import type { BorrowerId, Uuid } from '../../../contracts/primitives.ts';
import type { BorrowerStatus, KycStatus, OnboardingStep } from '../../../contracts/vocab.ts';
import { safeEqual, sha256 } from '../../crypto/hash.ts';
import { sql } from '../../db/sql.ts';
import { setScratch, scratch } from '../../http/context.ts';
import { COOKIES, DEVICE_COOKIE_MAX_AGE_S, clearCookie, readCookie, writeCookie } from '../../http/cookies.ts';
import { authClaims, phoneHint, uaFamily, type BorrowerAuthDeps } from './deps.ts';
import { hasLiveStaffMarker, staffMarkerSecret } from './staffMarker.ts';

export const BORROWER_IDLE_MS = 15 * 60_000;
export const BORROWER_ABSOLUTE_MS = 12 * 3_600_000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

// ── device cookie ──────────────────────────────────────────────────────────────────────────────────
export function readDeviceSecret(c: Context<AppEnv>): string | null {
  const fresh = scratch<string>(c, 'device');
  if (fresh) return fresh;
  const v = readCookie(c, COOKIES.device);
  return v && TOKEN.test(v) ? v : null;
}

export function rotateDeviceSecret(c: Context<AppEnv>): string {
  const s = randomBytes(32).toString('base64url');
  writeCookie(c, COOKIES.device, s, { sameSite: 'Lax', maxAgeS: DEVICE_COOKIE_MAX_AGE_S });
  setScratch(c, 'device', s);
  return s;
}

/** The device secret, set on the first visit. */
export function ensureDeviceSecret(c: Context<AppEnv>): string {
  return readDeviceSecret(c) ?? rotateDeviceSecret(c);
}

export const deviceHashOf = (d: BorrowerAuthDeps, secret: string): Buffer => d.crypto.bidxFor(d.plane().id, 'device', secret);

// ── sessions ───────────────────────────────────────────────────────────────────────────────────────
export type AuthMethod = 'pin' | 'passkey' | 'otp+pin';

/** Creates a session row (app_auth tx) and sets the cookie (rotation: always a fresh token). */
export async function createSession(d: BorrowerAuthDeps, c: Context<AppEnv>, tx: Tx, s: { borrowerId: BorrowerId; deviceId: Uuid; authMethod: AuthMethod }): Promise<Uuid> {
  const token = randomBytes(32).toString('base64url');
  const id = d.ids.uuid();
  const now = d.clock.now();
  await tx.execute(sql`INSERT INTO borrower_sessions (id, borrower_id, device_id, token_hash, auth_method, created_at, last_seen_at, idle_expires_at,
      absolute_expires_at, ua_family)
    VALUES (${id}, ${s.borrowerId}, ${s.deviceId}, ${sha256(token)}, ${s.authMethod}, ${now}, ${now}, ${new Date(now.getTime() + BORROWER_IDLE_MS)},
      ${new Date(now.getTime() + BORROWER_ABSOLUTE_MS)}, ${uaFamily(c.req.header('user-agent'))})`);
  writeCookie(c, COOKIES.borrowerSession, token, { sameSite: 'Lax' });
  setScratch(c, 'sid', token);
  return id;
}

interface SessionRow {
  session_id: Uuid; borrower_id: BorrowerId; device_id: Uuid; auth_method: AuthMethod; idle_expires_at: Date; absolute_expires_at: Date;
  revoked_at: Date | null; ua_family: string | null; device_hash: Buffer; d_status: 'cooling_off' | 'trusted' | 'revoked'; d_revoked_at: Date | null;
  first_device: boolean; consent_capable_at: Date; staff_marked: boolean; status: BorrowerStatus; onboarding_step: OnboardingStep;
  kyc_status: KycStatus; consent_hold_until: Date | null; is_synthetic: boolean; phone_enc: Buffer;
}

export function borrowerContext(c: Context<AppEnv>, r: SessionRow, phone: string, staffMarked: boolean, deviceStatus: 'trusted' | 'cooling_off'): BorrowerCtx {
  return {
    borrowerId: r.borrower_id, sessionId: r.session_id, deviceId: r.device_id, status: r.status, onboardingStep: r.onboarding_step, kycStatus: r.kyc_status,
    device: { status: deviceStatus, firstDevice: r.first_device, consentCapableAt: r.consent_capable_at, staffMarked },
    consentHoldUntil: r.consent_hold_until, authMethod: r.auth_method, phoneHint: phoneHint(phone), isSynthetic: r.is_synthetic,
    claims: (extra = {}) => ({
      request_id: c.var.requestId, borrower_id: r.borrower_id, session_id: r.session_id, device_id: r.device_id, actor_type: 'borrower',
      ...(extra.step_up_id ? { step_up_id: extra.step_up_id } : {}), ...(extra.pin_proof_id ? { pin_proof_id: extra.pin_proof_id } : {}),
    }),
  };
}

/**
 * Soft-loads the borrower session of this request (session middleware): sets c.var.borrower when valid, clears a
 * dead cookie, touches the idle timer, flips cooling_off → trusted after consent_capable_at, applies the staff marker.
 */
export async function loadBorrowerSession(d: BorrowerAuthDeps, c: Context<AppEnv>): Promise<BorrowerCtx | null> {
  const token = readCookie(c, COOKIES.borrowerSession);
  if (!token || !TOKEN.test(token)) return null;
  const secret = readDeviceSecret(c);
  const ua = uaFamily(c.req.header('user-agent'));
  const plane = d.plane();
  const now = d.clock.now();
  const markerSecret = staffMarkerSecret(c, d.kms());
  const out = await plane.db.withRole('app_auth', authClaims(c), async (tx) => {
    const r = await tx.maybeOne<SessionRow>(sql`SELECT s.id AS session_id, s.borrower_id, s.device_id, s.auth_method, s.idle_expires_at,
        s.absolute_expires_at, s.revoked_at, s.ua_family, d.device_hash, d.status AS d_status, d.revoked_at AS d_revoked_at, d.first_device,
        d.consent_capable_at, d.staff_marked, b.status, b.onboarding_step, b.kyc_status, b.consent_hold_until, b.is_synthetic, b.phone_enc
      FROM borrower_sessions s JOIN borrower_devices d ON d.id = s.device_id JOIN borrowers b ON b.id = s.borrower_id
      WHERE s.token_hash = ${sha256(token)}`);
    if (!r || r.revoked_at || r.idle_expires_at <= now || r.absolute_expires_at <= now) return { ctx: null, dead: true };
    if (!secret || !safeEqual(r.device_hash, deviceHashOf(d, secret)) || r.d_status === 'revoked' || r.d_revoked_at
      || r.status === 'deleted' || r.status === 'locked') {
      return { ctx: null, dead: true };
    }
    if (r.ua_family && r.ua_family !== ua) {
      await tx.execute(sql`UPDATE borrower_sessions SET revoked_at = ${now}, revoke_reason = 'ua_change' WHERE id = ${r.session_id}`);
      return { ctx: null, dead: true, uaChange: { borrower: r.borrower_id, session: r.session_id } };
    }
    await tx.execute(sql`UPDATE borrower_sessions SET last_seen_at = ${now},
      idle_expires_at = least(${new Date(now.getTime() + BORROWER_IDLE_MS)}::timestamptz, absolute_expires_at) WHERE id = ${r.session_id}`);
    let devStatus: 'trusted' | 'cooling_off' = r.d_status === 'trusted' ? 'trusted' : 'cooling_off';
    if (devStatus === 'cooling_off' && r.consent_capable_at <= now) {
      await tx.execute(sql`UPDATE borrower_devices SET status = 'trusted' WHERE id = ${r.device_id} AND status = 'cooling_off'`);
      devStatus = 'trusted';
    }
    let staffMarked = r.staff_marked;
    if (!staffMarked && (await hasLiveStaffMarker(tx, markerSecret, now))) {
      await tx.execute(sql`UPDATE borrower_devices SET staff_marked = true WHERE id = ${r.device_id}`);
      staffMarked = true;
    }
    await tx.execute(sql`UPDATE borrower_devices SET last_seen_at = ${now} WHERE id = ${r.device_id}`);
    const phone = await d.crypto.open<string>(tx, { table: 'borrowers', column: 'phone_enc', rowId: r.borrower_id, owner: { borrowerId: r.borrower_id } }, r.phone_enc);
    return { ctx: borrowerContext(c, r, phone, staffMarked, devStatus), dead: false };
  });
  if (out.dead) clearCookie(c, COOKIES.borrowerSession);
  if ('uaChange' in out && out.uaChange) {
    void d.alerts?.raise({ rule: 'A05-b', severity: 'medium', dedupeKey: `ua:${out.uaChange.session}`, subject: { borrower_id: out.uaChange.borrower, session_id: out.uaChange.session } }).catch(() => {});
  }
  return out.ctx;
}

/** Revokes every live session of a borrower (except one), in the caller's tx (app_borrower own, app_auth, app_system). */
export async function revokeAllSessions(tx: Tx, borrowerId: BorrowerId, reason: string, at: Date, exceptSessionId?: Uuid): Promise<number> {
  const r = await tx.execute(exceptSessionId
    ? sql`UPDATE borrower_sessions SET revoked_at = ${at}, revoke_reason = ${reason} WHERE borrower_id = ${borrowerId} AND revoked_at IS NULL AND id <> ${exceptSessionId}`
    : sql`UPDATE borrower_sessions SET revoked_at = ${at}, revoke_reason = ${reason} WHERE borrower_id = ${borrowerId} AND revoked_at IS NULL`);
  return r.rowCount;
}
