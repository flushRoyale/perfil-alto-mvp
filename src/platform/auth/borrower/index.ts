// Borrower authentication (§6.1): the BorrowerAuthService implementation, the web listener's session layer
// (device cookie, borrower session, CSRF binding), the guards requireBorrower / requireConsentCapableDevice /
// requireStepUp, and the foundation routes /s/confirmar/:id, /salir, /r/:code and /_marcar-equipo.
import type { Context, MiddlewareHandler } from 'hono';
import { AppError } from '../../../contracts/errors.ts';
import type { AppEnv, BorrowerCtx } from '../../../contracts/http.ts';
import type { RouteBuilder } from '../../../contracts/module.ts';
import type { BorrowerAuthService, DeviceView, Tx } from '../../../contracts/platform.ts';
import type { BorrowerId, Uuid } from '../../../contracts/primitives.ts';
import { hashPin, pinPolicyViolation } from '../../crypto/pin.ts';
import { formatDateEs } from '../../i18n/es.ts';
import { claimsOf } from '../../db/db.ts';
import { isUuid } from '../../ids/uuidv7.ts';
import { sql } from '../../db/sql.ts';
import { scratch, setScratch } from '../../http/context.ts';
import { clearCookie, COOKIES } from '../../http/cookies.ts';
import { FLOW_COOKIES, ensureFlow, flowBinding } from '../../http/flow.ts';
import type { SessionLayer } from '../../http/app.ts';
import type { PageGuards } from '../../http/routeBuilder.ts';
import { RouteRegistrationError } from '../../http/inventory.ts';
import { rateTake, RateLimitedError, BORROWER_SESSION_LIMIT } from '../../security/rateLimit.ts';
import { normalizePhoneBo, ValidationError } from '../../validation/index.ts';
import { authClaims, ipHmacOf, systemClaims, type BorrowerAuthDeps } from './deps.ts';
import { createFlows } from './flows.ts';
import { createOtp } from './otp.ts';
import { createBorrowerPasskeys } from './passkeys.ts';
import { createPinChecker, createPinService } from './pin.ts';
import { forgetDevice, registerBorrowerRoutes } from './routes.tsx';
import { createSession, deviceHashOf, ensureDeviceSecret, loadBorrowerSession, readDeviceSecret, revokeAllSessions, rotateDeviceSecret } from './sessions.ts';
import { registerStaffMarkerRoute } from './staffMarker.ts';
import { createStepUp, useStepUp } from './stepUp.tsx';

export * from './deps.ts';
export { createSession, loadBorrowerSession, revokeAllSessions, deviceHashOf, readDeviceSecret, ensureDeviceSecret } from './sessions.ts';
export { usePinProof, insertPinProof, lockLadder, PIN_PROOF_TTL_MS } from './pin.ts';
export { stepUpActionHash, useStepUp, assertDeviceMayConfirm, STEP_UP_TTL_MS } from './stepUp.tsx';
export { issueStaffMarkerToken, verifyStaffMarkerToken } from './staffMarker.ts';
export { currentFlow } from './flows.ts';

export interface PlatformBorrowerAuthService extends BorrowerAuthService {
  /** The live pre-auth flow of this browser (onboarding pages: state, OTP challenge id). */
  currentFlow(c: Context<AppEnv>): Promise<{ flowId: Uuid; kind: string; state: string; otpChallengeId: Uuid | null } | null>;
}

export interface BorrowerGuards {
  requireBorrower(): MiddlewareHandler<AppEnv>;
  requireConsentCapableDevice(): MiddlewareHandler<AppEnv>;
  requireStepUp: ReturnType<typeof createStepUp>['requireStepUp'];
}

export interface BorrowerAuth {
  service: PlatformBorrowerAuthService;
  guards: BorrowerGuards;
  /** The web listener's session layer (device cookie, borrower session, CSRF binding). */
  session: SessionLayer;
  /** PageGuards for the web RouteBuilder. */
  pageGuards: PageGuards;
  registerRoutes(r: RouteBuilder): void;
}

export const GUARDS_SCRATCH = 'guards';
const BOT_SCRATCH = 'botGuard';

/**
 * BotGuard fields for a pre-auth form on the web listener (signup): the render token for `_bt` (valid 3 s – 2 h) and
 * the honeypot field name to render empty and hidden. Available on every web request.
 */
export function botFormFields(c: Context<AppEnv>, formId = 'signup'): { token: string; tokenField: string; honeypotField: string } {
  const g = scratch<BorrowerAuthDeps['botGuard']>(c, BOT_SCRATCH);
  if (!g) throw new AppError('internal', 500, 'err.internal', { guard: 'bot' });
  return { token: g.renderToken(formId), tokenField: g.tokenField, honeypotField: g.honeypotField };
}

export function createBorrowerAuth(d: BorrowerAuthDeps): BorrowerAuth {
  const checker = createPinChecker(d);
  const pin = createPinService(d, checker);
  const otp = createOtp(d);
  const flows = createFlows(d, checker);
  const stepUp = createStepUp(d, checker, otp);
  const passkeys = createBorrowerPasskeys(d);
  const hmac = (x: Buffer): Buffer => d.kms().hmac('session', x);

  const requireBorrower = (): MiddlewareHandler<AppEnv> => async (c, next) => {
    const b = c.var.borrower;
    if (!b) throw new AppError('auth.required', 401, 'err.auth.required');
    const t = await d.plane().db.withRole('app_borrower', b.claims(), (tx) => rateTake(tx, `brw:s:${b.sessionId}`, BORROWER_SESSION_LIMIT.capacity, BORROWER_SESSION_LIMIT.refillPerSec));
    if (!t.allowed) throw new RateLimitedError(t.retryAfterS);
    await next();
  };

  const requireConsentCapableDevice = (): MiddlewareHandler<AppEnv> => async (c, next) => {
    const b = c.var.borrower;
    if (!b) throw new AppError('auth.required', 401, 'err.auth.required');
    const now = d.clock.now();
    if (b.device.staffMarked) {
      void d.alerts?.raise({ rule: 'A29', severity: 'high', dedupeKey: `staffdev:${b.deviceId}`, subject: { borrower_id: b.borrowerId, device_id: b.deviceId } }).catch(() => {});
      throw new AppError('consent.staff_device', 403, 'err.consent.staff_device');
    }
    if (b.device.consentCapableAt > now) {
      const t = await d.plane().db.withRole('app_borrower', b.claims(), (tx) => rateTake(tx, `brw:cooloff:${b.deviceId}`, 3, 3 / 86_400));
      if (!t.allowed) void d.alerts?.raise({ rule: 'A30', severity: 'medium', dedupeKey: `cooloff:${b.deviceId}`, subject: { borrower_id: b.borrowerId, device_id: b.deviceId } }).catch(() => {});
      throw new AppError('consent.device_cooling_off', 403, 'err.consent.device_cooling_off');
    }
    // the borrower's own status (active, KYC) is checked by consent_append_grant in the DB (§4.7)
    if (b.consentHoldUntil && b.consentHoldUntil > now) throw new AppError('consent.account_on_hold', 403, 'err.consent.account_on_hold');
    await next();
  };

  const guards: BorrowerGuards = { requireBorrower, requireConsentCapableDevice, requireStepUp: stepUp.requireStepUp };

  const session: SessionLayer = {
    middleware: async (c, next) => {
      setScratch(c, GUARDS_SCRATCH, guards);
      setScratch(c, BOT_SCRATCH, d.botGuard);
      ensureDeviceSecret(c);
      const b = await loadBorrowerSession(d, c);
      if (b) c.set('borrower', b);
      await next();
    },
    csrfBinding: (c) => (c.var.borrower ? `sid:${c.var.borrower.sessionId}` : flowBinding(c, FLOW_COOKIES.web!)),
  };

  const pageGuards: PageGuards = {
    preAuth: () => async (c, next) => { ensureFlow(c, FLOW_COOKIES.web!, hmac); await next(); },
    borrower: () => requireBorrower(),
    borrowerConsentCapable: () => [requireBorrower(), requireConsentCapableDevice()],
    org: () => { throw new RouteRegistrationError("guard 'org' is not available on the web listener"); },
  };

  const requireStep = (c: Context<AppEnv>, action: string): BorrowerCtx => {
    const b = c.var.borrower;
    if (!b) throw new AppError('auth.required', 401, 'err.auth.required');
    if (c.var.stepUp?.action !== action) throw new AppError('stepup.required', 403, 'err.stepup.required');
    return b;
  };

  async function sessionAfterLogin(c: Context<AppEnv>, borrowerId: BorrowerId, deviceId: Uuid, method: 'pin' | 'passkey'): Promise<void> {
    const now = d.clock.now();
    const prior = c.var.borrower;
    await d.plane().db.withRole('app_auth', authClaims(c), async (tx) => {
      if (prior) await tx.execute(sql`UPDATE borrower_sessions SET revoked_at = ${now}, revoke_reason = 'rotated' WHERE id = ${prior.sessionId} AND revoked_at IS NULL`);
      await createSession(d, c, tx, { borrowerId, deviceId, authMethod: method });
      const dev = await tx.one<{ device_hash: Buffer }>(sql`SELECT device_hash FROM borrower_devices WHERE id = ${deviceId}`);
      await tx.execute(sql`INSERT INTO device_events (device_hash, borrower_id, event, ip_hmac, occurred_at) VALUES (${dev.device_hash}, ${borrowerId}, 'login', ${ipHmacOf(d, c)}, ${now})`);
      await d.audit.append(tx, { action: 'auth.borrower.login', outcome: 'success', actor: { type: 'borrower', id: borrowerId }, subjectBorrowerId: borrowerId,
        details: { auth_method: method, device_id: deviceId } });
    });
  }

  const service: PlatformBorrowerAuthService = {
    pin,
    otp: { send: otp.send, verify: otp.verify },
    flows: { start: flows.start, completeSignup: flows.completeSignup, completeNewDeviceLogin: flows.completeNewDeviceLogin },

    async loginKnownDevice(c, input) {
      if ('passkeyResponse' in input) {
        const r = await passkeys.verifyLogin(c, input.passkeyResponse);
        if (!r) return { ok: false, reason: 'passkey_invalid' };
        await sessionAfterLogin(c, r.borrowerId as BorrowerId, r.deviceId, 'passkey');
        return { ok: true };
      }
      const secret = readDeviceSecret(c);
      if (!secret || !isUuid(input.borrowerId)) return { ok: false, reason: 'wrong_pin' };
      const hash = deviceHashOf(d, secret);
      const dev = await d.plane().db.withRole('app_auth', authClaims(c), (tx) => tx.maybeOne<{ id: Uuid }>(sql`SELECT dv.id FROM borrower_devices dv
        JOIN borrowers b ON b.id = dv.borrower_id
        WHERE dv.borrower_id = ${input.borrowerId} AND dv.device_hash = ${hash} AND dv.status <> 'revoked' AND dv.revoked_at IS NULL AND b.status NOT IN ('deleted', 'locked')`));
      if (!dev) return { ok: false, reason: 'wrong_pin' };                // not bound here: the same answer as a wrong PIN
      const r = await checker.check(c, { borrowerId: input.borrowerId, pin: input.pin, deviceHash: hash });
      if (!r.ok) return { ok: false, reason: r.reason };
      await sessionAfterLogin(c, input.borrowerId, dev.id, 'pin');
      return { ok: true };
    },

    recovery: {
      async complete(c, recoveryCaseId, newPin) {
        const plane = d.plane();
        const rc = await plane.db.withRole('app_auth', authClaims(c), (tx) => tx.maybeOne<{ borrower_id: BorrowerId; status: string; expires_at: Date; method: string }>(
          sql`SELECT borrower_id, status, expires_at, method FROM recovery_cases WHERE id = ${recoveryCaseId}`));
        const now = d.clock.now();
        if (!rc || !['attested', 'liveness_passed'].includes(rc.status) || rc.expires_at <= now) throw new AppError('not_found', 404, 'err.not_found');
        const phone = await plane.db.withRole('app_system', systemClaims(c, 'auth.recovery'), async (tx) => {
          const b = await tx.one<{ phone_enc: Buffer }>(sql`SELECT phone_enc FROM borrowers WHERE id = ${rc.borrower_id}`);
          return d.crypto.open<string>(tx, { table: 'borrowers', column: 'phone_enc', rowId: rc.borrower_id, owner: { borrowerId: rc.borrower_id } }, b.phone_enc);
        });
        if (pinPolicyViolation(newPin, { phoneE164: phone })) throw new AppError('auth.pin_weak', 400, 'err.auth.pin_weak');
        const hash = await hashPin(newPin, { borrowerId: rc.borrower_id, pepper: d.kms().pinPepper(), profile: d.pinProfile });
        // the hold first: if anything after fails, the account is only paused (never half-recovered)
        await plane.db.withRole('app_system', systemClaims(c, 'auth.recovery'), (tx) => tx.execute(sql`UPDATE borrowers SET consent_hold_until = ${new Date(now.getTime() + 24 * 3_600_000)},
          updated_at = ${now} WHERE id = ${rc.borrower_id}`));
        const secret = rotateDeviceSecret(c);
        const devHash = deviceHashOf(d, secret);
        const deviceId = d.ids.uuid();
        await plane.db.withRole('app_auth', authClaims(c), async (tx) => {
          await revokeAllSessions(tx, rc.borrower_id, 'recovery', now);
          await tx.execute(sql`UPDATE borrower_devices SET status = 'revoked', revoked_at = ${now}, revoke_reason = 'recovery' WHERE borrower_id = ${rc.borrower_id} AND status <> 'revoked'`);
          await tx.execute(sql`UPDATE borrower_passkeys SET revoked_at = ${now} WHERE borrower_id = ${rc.borrower_id} AND revoked_at IS NULL`);
          await tx.execute(sql`UPDATE borrower_credentials SET pin_hash = ${hash.hash}, pin_pepper_version = ${hash.pepperVersion}, pin_set_at = ${now}, failed_count = 0,
            lock_level = 0, locked_until = NULL, requires_recovery = false WHERE borrower_id = ${rc.borrower_id}`);
          await tx.execute(sql`INSERT INTO borrower_devices (id, borrower_id, device_hash, status, first_device, bound_at, consent_capable_at, ua_family, last_seen_at)
            VALUES (${deviceId}, ${rc.borrower_id}, ${devHash}, 'cooling_off', false, ${now}, ${new Date(now.getTime() + d.defaults.newDeviceCoolingOffHours * 3_600_000)}, null, ${now})`);
          await tx.execute(sql`UPDATE recovery_cases SET status = 'completed', completed_at = ${now}, new_device_id = ${deviceId} WHERE id = ${recoveryCaseId}`);
          await createSession(d, c, tx, { borrowerId: rc.borrower_id, deviceId, authMethod: 'otp+pin' });
          await d.events.emit(tx, 'borrower.recovered', { borrower_id: rc.borrower_id, recovery_case_id: recoveryCaseId });
          await d.audit.append(tx, { action: 'auth.borrower.recovery.completed', outcome: 'success', actor: { type: 'borrower', id: rc.borrower_id },
            subjectBorrowerId: rc.borrower_id, details: { recovery_case_id: recoveryCaseId, method: rc.method } });
        });
      },
    },

    phone: {
      async begin(c, newPhoneE164) {
        const b = requireStep(c, 'phone.change');
        const phone = normalizePhoneBo(newPhoneE164);
        if (!phone) throw new ValidationError([{ path: 'telefono', code: 'format' }]);
        const plane = d.plane();
        const bidx = d.crypto.bidxFor(plane.id, 'phone', phone);
        const taken = await plane.db.withRole('app_auth', authClaims(c), (tx) => tx.maybeOne(sql`SELECT 1 AS x FROM borrowers WHERE phone_bidx = ${bidx} AND status <> 'deleted'`));
        if (taken) throw new ValidationError([{ path: 'telefono', code: 'format' }]);
        const sent = await otp.send(c, { purpose: 'phone_change', phoneE164: phone, borrowerId: b.borrowerId });
        if ('refused' in sent) throw new AppError('auth.otp_rate_limited', 429, 'err.auth.otp_rate_limited');
        const id = d.ids.uuid();
        const now = d.clock.now();
        await plane.db.withRole('app_borrower', b.claims({ step_up_id: c.var.stepUp?.id as Uuid }), async (tx) => {
          const enc = await d.crypto.seal(tx, { table: 'phone_changes', column: 'new_phone_enc', rowId: id, owner: { borrowerId: b.borrowerId } }, phone);
          await tx.execute(sql`INSERT INTO phone_changes (id, borrower_id, new_phone_enc, new_phone_bidx, step_up_id, otp_challenge_id, status, created_at)
            VALUES (${id}, ${b.borrowerId}, ${enc}, ${bidx}, ${c.var.stepUp?.id ?? null}, ${sent.challengeId}, 'pending', ${now})`);
          await useStepUp(tx, c.var.stepUp as NonNullable<AppEnv['Variables']['stepUp']>, now);
        });
        return { phoneChangeId: id };
      },
      async confirm(c, phoneChangeId, otpCode) {
        const b = c.var.borrower;
        if (!b) throw new AppError('auth.required', 401, 'err.auth.required');
        const plane = d.plane();
        const pc = await plane.db.withRole('app_borrower', b.claims(), (tx) => tx.maybeOne<{ otp_challenge_id: Uuid; new_phone_enc: Buffer; new_phone_bidx: Buffer; status: string }>(
          sql`SELECT otp_challenge_id, new_phone_enc, new_phone_bidx, status FROM phone_changes WHERE id = ${phoneChangeId} AND borrower_id = ${b.borrowerId}`));
        if (!pc || pc.status !== 'pending') throw new AppError('not_found', 404, 'err.not_found');
        const vr = await otp.verify(c, pc.otp_challenge_id, otpCode);
        if (!vr.ok) throw new AppError(vr.reason === 'wrong' ? 'auth.otp_invalid' : 'auth.otp_expired', 400, vr.reason === 'wrong' ? 'err.auth.otp_invalid' : 'err.auth.otp_expired');
        const now = d.clock.now();
        await plane.db.withRole('app_system', systemClaims(c, 'auth.phone_change'), async (tx) => {
          const cur = await tx.one<{ phone_enc: Buffer }>(sql`SELECT phone_enc FROM borrowers WHERE id = ${b.borrowerId}`);
          const oldPhone = await d.crypto.open<string>(tx, { table: 'borrowers', column: 'phone_enc', rowId: b.borrowerId, owner: { borrowerId: b.borrowerId } }, cur.phone_enc);
          const newPhone = await d.crypto.open<string>(tx, { table: 'phone_changes', column: 'new_phone_enc', rowId: phoneChangeId, owner: { borrowerId: b.borrowerId } }, pc.new_phone_enc);
          if (d.notify.registry.get('PHONE_CHANGED_OLD')) {
            const link = await d.notify.shortLink(tx, b.borrowerId, '/s/mis-datos/numero');
            await d.notify.enqueue(tx, { templateId: 'PHONE_CHANGED_OLD', params: { date: formatDateEs(now), short_link: link },
              to: { phoneE164: oldPhone }, dedupeKey: `phone_changed_old:${phoneChangeId}` });
          }
          const enc = await d.crypto.seal(tx, { table: 'borrowers', column: 'phone_enc', rowId: b.borrowerId, owner: { borrowerId: b.borrowerId } }, newPhone);
          await tx.execute(sql`UPDATE borrowers SET phone_enc = ${enc}, phone_bidx = ${pc.new_phone_bidx}, consent_hold_until = ${new Date(now.getTime() + 24 * 3_600_000)},
            updated_at = ${now} WHERE id = ${b.borrowerId}`);
          await tx.execute(sql`UPDATE phone_changes SET status = 'completed', completed_at = ${now} WHERE id = ${phoneChangeId}`);
          await revokeAllSessions(tx, b.borrowerId, 'phone_change', now, b.sessionId);
          await d.events.emit(tx, 'borrower.phone_changed', { borrower_id: b.borrowerId });
          await d.audit.append(tx, { action: 'auth.borrower.phone_changed', outcome: 'success', actor: { type: 'system' }, subjectBorrowerId: b.borrowerId });
        });
      },
    },

    async changePin(c, newPin) {
      const b = requireStep(c, 'pin.change');
      const plane = d.plane();
      const phone = await plane.db.withRole('app_borrower', b.claims(), async (tx) => {
        const r = await tx.one<{ phone_enc: Buffer }>(sql`SELECT phone_enc FROM borrowers WHERE id = ${b.borrowerId}`);
        return d.crypto.open<string>(tx, { table: 'borrowers', column: 'phone_enc', rowId: b.borrowerId, owner: { borrowerId: b.borrowerId } }, r.phone_enc);
      });
      if (pinPolicyViolation(newPin, { phoneE164: phone })) throw new AppError('auth.pin_weak', 400, 'err.auth.pin_weak');
      const hash = await hashPin(newPin, { borrowerId: b.borrowerId, pepper: d.kms().pinPepper(), profile: d.pinProfile });
      const now = d.clock.now();
      await plane.db.withRole('app_borrower', b.claims(), (tx) => useStepUp(tx, c.var.stepUp as NonNullable<AppEnv['Variables']['stepUp']>, now));
      await plane.db.withRole('app_auth', authClaims(c), async (tx) => {
        await tx.execute(sql`UPDATE borrower_credentials SET pin_hash = ${hash.hash}, pin_pepper_version = ${hash.pepperVersion}, pin_set_at = ${now}, failed_count = 0,
          lock_level = 0, locked_until = NULL WHERE borrower_id = ${b.borrowerId}`);
        await revokeAllSessions(tx, b.borrowerId, 'pin_change', now);
        await createSession(d, c, tx, { borrowerId: b.borrowerId, deviceId: b.deviceId, authMethod: 'pin' });   // rotation (§19.3)
        await d.audit.append(tx, { action: 'auth.borrower.pin_changed', outcome: 'success', actor: { type: 'borrower', id: b.borrowerId }, subjectBorrowerId: b.borrowerId });
      });
    },

    devices: {
      async list(tx: Tx): Promise<readonly DeviceView[]> {
        const me = claimsOf(tx);
        const rows = await tx.query<{ id: Uuid; label: string | null; status: 'cooling_off' | 'trusted' | 'revoked'; revoked_at: Date | null; bound_at: Date;
          consent_capable_at: Date; has_passkey: boolean }>(sql`SELECT dv.id, dv.label, dv.status, dv.revoked_at, dv.bound_at, dv.consent_capable_at,
            EXISTS (SELECT 1 FROM borrower_passkeys p WHERE p.device_id = dv.id AND p.revoked_at IS NULL) AS has_passkey
          FROM borrower_devices dv WHERE dv.borrower_id = ${me.borrower_id as string} ORDER BY dv.bound_at DESC`);
        return rows.map((r) => ({ id: r.id, label: r.label, status: r.revoked_at ? 'revoked' : r.status, boundAt: r.bound_at, consentCapableAt: r.consent_capable_at,
          current: r.id === me.device_id, hasPasskey: r.has_passkey }));
      },
      async revoke(tx, deviceId, reason) {
        const me = claimsOf(tx);
        const now = d.clock.now();
        const r = await tx.execute(sql`UPDATE borrower_devices SET revoked_at = ${now}, revoke_reason = ${reason.slice(0, 80)}
          WHERE id = ${deviceId} AND borrower_id = ${me.borrower_id as string} AND revoked_at IS NULL`);
        if (r.rowCount !== 1) throw new AppError('not_found', 404, 'err.not_found');
        await tx.execute(sql`UPDATE borrower_sessions SET revoked_at = ${now}, revoke_reason = 'device_revoked' WHERE device_id = ${deviceId} AND revoked_at IS NULL`);
        await tx.execute(sql`UPDATE borrower_passkeys SET revoked_at = ${now} WHERE device_id = ${deviceId} AND revoked_at IS NULL`);
        await d.audit.append(tx, { action: 'auth.borrower.device_revoked', outcome: 'success', actor: { type: 'borrower', id: me.borrower_id as string },
          subjectBorrowerId: me.borrower_id as BorrowerId, details: { device_id: deviceId, reason: 'borrower_request' } });
      },
      async forgetThisPhone(c) {
        await forgetDevice(d, c);
        clearCookie(c, COOKIES.device);
        clearCookie(c, COOKIES.borrowerSession);
      },
    },

    passkeys: { registrationOptions: passkeys.registrationOptions, register: passkeys.register, loginOptions: passkeys.loginOptions },

    sessions: {
      revokeAll: (tx, borrowerId, reason, exceptSessionId) => revokeAllSessions(tx, borrowerId, reason, d.clock.now(), exceptSessionId),
    },

    async currentFlow(c) {
      const f = await d.plane().db.withRole('app_auth', authClaims(c), (tx) => flows.currentFlow(c, tx));
      return f ? { flowId: f.id, kind: f.kind, state: f.state, otpChallengeId: f.otp_challenge_id } : null;
    },
  };

  function registerRoutes(r: RouteBuilder): void {
    stepUp.register(r);
    registerBorrowerRoutes(r, d);
    registerStaffMarkerRoute(r, { plane: d.plane, kms: d.kms, clock: d.clock, ids: d.ids, origins: d.origins });
  }

  return { service, guards, session, pageGuards, registerRoutes };
}
