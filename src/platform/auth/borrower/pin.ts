// PinService (§5.5, §6.1 lockout): charge-first verification outside transactions. Each attempt first takes the
// per-device (10 / 15 min) and per-IP-prefix (30 / day) velocity tokens and increments failed_count in a short
// app_auth transaction, then runs Argon2id outside any transaction, then resets the counter (success) or applies
// the ladder (failure): 5 → lock 15 min (level 1), +3 → 1 h (level 2), +3 → 24 h (level 3) + ACCOUNT_LOCKED,
// +3 → requires_recovery. A successful PIN resets counter and level. Success with a session writes a single-use
// pin_proofs row (2 min) bound to the borrower, device and session.
import type { Context } from 'hono';
import { AppError } from '../../../contracts/errors.ts';
import type { AppEnv } from '../../../contracts/http.ts';
import type { PinService, Tx } from '../../../contracts/platform.ts';
import type { BorrowerId, Uuid } from '../../../contracts/primitives.ts';
import type { PinProofPurpose } from '../../../contracts/vocab.ts';
import { hashPin, pinNeedsRehash, verifyPin } from '../../crypto/pin.ts';
import { sql } from '../../db/sql.ts';
import { rateTake } from '../../security/rateLimit.ts';
import { authClaims, ipHmacOf, keyHex, systemClaims, type BorrowerAuthDeps } from './deps.ts';

export const PIN_PROOF_TTL_MS = 2 * 60_000;

export type PinCheck =
  | { ok: true }
  | { ok: false; reason: 'wrong_pin' | 'locked' | 'requires_recovery'; attemptsLeft?: number; lockedUntil?: Date };

/** The ladder thresholds from config.defaults.lockout: counts at which levels 1..n lock, and the recovery count. */
export function lockLadder(l: { firstAfter: number; thenEvery: number; lockMinutes: readonly number[]; recoveryAfterLevel: number }) {
  const levels = l.lockMinutes.map((minutes, i) => ({ level: i + 1, at: l.firstAfter + i * l.thenEvery, minutes }));
  return { levels, recoveryAt: l.firstAfter + l.recoveryAfterLevel * l.thenEvery };
}

interface CredRow { pin_hash: string; pin_pepper_version: number; failed_count: number; lock_level: number; locked_until: Date | null; requires_recovery: boolean }

export interface PinCheckInput { borrowerId: BorrowerId; pin: string; deviceHash: Buffer | null }

export function createPinChecker(d: BorrowerAuthDeps) {
  const ladder = lockLadder(d.defaults.lockout);

  /** Charge-first PIN check for a borrower (login, step-up, revoke, PIN change). */
  async function check(c: Context<AppEnv>, i: PinCheckInput): Promise<PinCheck> {
    const plane = d.plane();
    const ip = ipHmacOf(d, c);
    const charged = await plane.db.withRole('app_auth', authClaims(c), async (tx) => {
      const cred = await tx.maybeOne<CredRow>(sql`SELECT pin_hash, pin_pepper_version, failed_count, lock_level, locked_until, requires_recovery
        FROM borrower_credentials WHERE borrower_id = ${i.borrowerId} FOR UPDATE`);
      if (!cred) return { kind: 'none' as const };
      if (cred.requires_recovery) return { kind: 'recovery' as const };
      const now = d.clock.now();
      if (cred.locked_until && cred.locked_until > now) return { kind: 'locked' as const, until: cred.locked_until };
      if (i.deviceHash) {
        const dv = await rateTake(tx, `auth:pin:dev:${keyHex(i.deviceHash)}`, 10, 10 / 900);
        if (!dv.allowed) return { kind: 'velocity' as const, until: new Date(now.getTime() + dv.retryAfterS * 1000) };
      }
      const iv = await rateTake(tx, `auth:pin:ip:${keyHex(ip)}`, 30, 30 / 86_400);
      if (!iv.allowed) return { kind: 'velocity' as const, until: new Date(now.getTime() + iv.retryAfterS * 1000) };
      const r = await tx.one<{ failed_count: number }>(sql`UPDATE borrower_credentials SET failed_count = failed_count + 1, last_failed_at = ${now}
        WHERE borrower_id = ${i.borrowerId} RETURNING failed_count`);
      return { kind: 'charged' as const, cred, count: r.failed_count };
    });
    if (charged.kind === 'none') return { ok: false, reason: 'wrong_pin' };
    if (charged.kind === 'recovery') return { ok: false, reason: 'requires_recovery' };
    if (charged.kind === 'locked' || charged.kind === 'velocity') return { ok: false, reason: 'locked', lockedUntil: charged.until };

    const ok = /^\d{6}$/.test(i.pin) && await verifyPin(i.pin, charged.cred.pin_hash, { borrowerId: i.borrowerId, pepper: d.kms().pinPepper(charged.cred.pin_pepper_version) });
    if (ok) {
      await plane.db.withRole('app_auth', authClaims(c), (tx) => tx.execute(sql`UPDATE borrower_credentials
        SET failed_count = 0, lock_level = 0, locked_until = NULL WHERE borrower_id = ${i.borrowerId}`));
      const pepper = d.kms().pinPepper();
      if (pinNeedsRehash(charged.cred.pin_hash, { profile: d.pinProfile, storedPepperVersion: charged.cred.pin_pepper_version, currentPepperVersion: pepper.version })) {
        const h = await hashPin(i.pin, { borrowerId: i.borrowerId, pepper, profile: d.pinProfile });
        await plane.db.withRole('app_auth', authClaims(c), (tx) => tx.execute(sql`UPDATE borrower_credentials SET pin_hash = ${h.hash},
          pin_pepper_version = ${h.pepperVersion} WHERE borrower_id = ${i.borrowerId}`));
      }
      return { ok: true };
    }

    // wrong PIN: the charge stays; apply the ladder
    const count = charged.count;
    const now = d.clock.now();
    const level = [...ladder.levels].reverse().find((l) => count >= l.at && l.level > charged.cred.lock_level);
    const recovery = count >= ladder.recoveryAt;
    const result = await plane.db.withRole('app_auth', authClaims(c), async (tx) => {
      if (recovery) {
        await tx.execute(sql`UPDATE borrower_credentials SET requires_recovery = true WHERE borrower_id = ${i.borrowerId}`);
      } else if (level) {
        await tx.execute(sql`UPDATE borrower_credentials SET lock_level = ${level.level}, locked_until = ${new Date(now.getTime() + level.minutes * 60_000)}
          WHERE borrower_id = ${i.borrowerId}`);
      }
      const nextAt = ladder.levels.find((l) => l.at > count)?.at ?? ladder.recoveryAt;
      const attemptsLeft = Math.max(0, nextAt - count);
      await d.audit.append(tx, { action: 'auth.borrower.login_failed', outcome: 'failure', actor: { type: 'borrower', id: i.borrowerId },
        subjectBorrowerId: i.borrowerId, details: { reason: 'wrong_pin', attempts_left: attemptsLeft } });
      if (level || recovery) {
        await d.audit.append(tx, { action: 'auth.borrower.locked', outcome: 'success', actor: { type: 'system' }, subjectBorrowerId: i.borrowerId,
          details: { lock_level: recovery ? 4 : (level?.level ?? 0) } });
      }
      return { attemptsLeft };
    });
    if (recovery) return { ok: false, reason: 'requires_recovery' };
    if (level) {
      if (level.level === ladder.levels.length) await notifyLocked(c, i.borrowerId);
      return { ok: false, reason: 'locked', lockedUntil: new Date(now.getTime() + level.minutes * 60_000) };
    }
    return { ok: false, reason: 'wrong_pin', attemptsLeft: result.attemptsLeft };
  }

  /** ACCOUNT_LOCKED to the account phone (level 3), as app_system (the borrower has no session). */
  async function notifyLocked(c: Context<AppEnv>, borrowerId: BorrowerId): Promise<void> {
    try {
      await d.plane().db.withRole('app_system', systemClaims(c, 'auth.account_locked'), async (tx) => {
        const link = await d.notify.shortLink(tx, borrowerId, '/s/inicio');
        await d.notify.enqueue(tx, { templateId: 'ACCOUNT_LOCKED', params: { short_link: link }, to: { borrowerId },
          dedupeKey: `locked:${borrowerId}:${d.clock.today()}` });
      });
    } catch (e) {
      d.log?.error('auth.account_locked_notify_failed', { borrower_id: borrowerId }, e);
    }
  }

  return { check, ladder };
}

export function createPinService(d: BorrowerAuthDeps, checker: ReturnType<typeof createPinChecker>): PinService {
  return {
    async verify(c, input) {
      const b = c.var.borrower;
      const borrowerId = (b?.borrowerId ?? input.borrowerId) as BorrowerId | undefined;
      if (!borrowerId) throw new AppError('auth.required', 401, 'err.auth.required');
      let deviceId: Uuid | null = b?.deviceId ?? null;
      let deviceHash: Buffer | null = null;
      const plane = d.plane();
      if (b) {
        const row = await plane.db.withRole('app_auth', authClaims(c), (tx) => tx.maybeOne<{ device_hash: Buffer }>(
          sql`SELECT device_hash FROM borrower_devices WHERE id = ${b.deviceId}`));
        deviceHash = row?.device_hash ?? null;
      } else {
        throw new AppError('auth.required', 401, 'err.auth.required');   // proofs always need a session (§7.11)
      }
      const r = await checker.check(c, { borrowerId, pin: input.pin, deviceHash });
      if (!r.ok) return r;
      const id = d.ids.uuid();
      const now = d.clock.now();
      await plane.db.withRole('app_auth', authClaims(c), (tx) => insertPinProof(tx, {
        id, borrowerId, deviceId: deviceId as Uuid, sessionId: b.sessionId, purpose: input.purpose, now,
      }));
      deviceId = null;
      return { ok: true, pinProofId: id };
    },
  };
}

export async function insertPinProof(tx: Tx, p: { id: Uuid; borrowerId: BorrowerId; deviceId: Uuid; sessionId: Uuid | null; purpose: PinProofPurpose; now: Date }): Promise<void> {
  await tx.execute(sql`INSERT INTO pin_proofs (id, borrower_id, device_id, session_id, purpose, created_at, expires_at)
    VALUES (${p.id}, ${p.borrowerId}, ${p.deviceId}, ${p.sessionId}, ${p.purpose}, ${p.now}, ${new Date(p.now.getTime() + PIN_PROOF_TTL_MS)})`);
}

/**
 * Consumes a PIN proof (app_borrower): unused, unexpired, same borrower + device + session, expected purpose.
 * (consent_append_revoke consumes 'consent.revoke' proofs itself through the pin_proof_id claim.)
 */
export async function usePinProof(tx: Tx, p: { pinProofId: Uuid; purpose: PinProofPurpose; borrowerId: BorrowerId; deviceId: Uuid; sessionId: Uuid; now: Date }): Promise<void> {
  const r = await tx.execute(sql`UPDATE pin_proofs SET used_at = ${p.now} WHERE id = ${p.pinProofId} AND borrower_id = ${p.borrowerId}
    AND device_id = ${p.deviceId} AND session_id = ${p.sessionId} AND purpose = ${p.purpose} AND used_at IS NULL AND expires_at > ${p.now}`);
  if (r.rowCount !== 1) throw new AppError('stepup.invalid', 403, 'err.stepup.invalid');
}
