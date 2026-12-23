// Borrower passkeys (§6.1): registration needs a completed `passkey.register` step-up on a trusted device
// (platform authenticator, residentKey preferred, UV required, attestation none). A passkey is bound to its device
// row and revoked with it, and it is used ONLY to log in on that device: consent, revoke and step-up always need the PIN.
import type { Context } from 'hono';
import { AppError } from '../../../contracts/errors.ts';
import type { AppEnv, BorrowerCtx } from '../../../contracts/http.ts';
import type { Uuid } from '../../../contracts/primitives.ts';
import { sql } from '../../db/sql.ts';
import { uuidToBytes } from '../../ids/uuidv7.ts';
import {
  CHALLENGE_TTL_MS, assertionCredentialId, authenticationOptions, clientChallenge, newChallenge, registrationOptions, verifyAssertion, verifyRegistration,
} from '../webauthn.ts';
import { authClaims, type BorrowerAuthDeps } from './deps.ts';
import { useStepUp } from './stepUp.tsx';
import { deviceHashOf, readDeviceSecret } from './sessions.ts';

export function createBorrowerPasskeys(d: BorrowerAuthDeps) {
  const origin = (): string => d.origins.web;

  function requireRegisterStepUp(c: Context<AppEnv>): BorrowerCtx {
    const b = c.var.borrower;
    if (!b) throw new AppError('auth.required', 401, 'err.auth.required');
    if (c.var.stepUp?.action !== 'passkey.register') throw new AppError('stepup.required', 403, 'err.stepup.required');
    if (b.device.status !== 'trusted' || b.device.staffMarked) throw new AppError('consent.device_not_allowed', 403, 'err.consent.device_not_allowed');
    return b;
  }

  async function registrationOptionsFor(c: Context<AppEnv>): Promise<unknown> {
    const b = requireRegisterStepUp(c);
    const challenge = newChallenge();
    const now = d.clock.now();
    const existing = await d.plane().db.withRole('app_borrower', b.claims(), async (tx) => {
      await tx.execute(sql`INSERT INTO borrower_webauthn_challenges (id, borrower_id, device_id, purpose, challenge, expires_at)
        VALUES (${d.ids.uuid()}, ${b.borrowerId}, ${b.deviceId}, 'register', ${challenge}, ${new Date(now.getTime() + CHALLENGE_TTL_MS)})`);
      return tx.query<{ credential_id: Buffer }>(sql`SELECT credential_id FROM borrower_passkeys WHERE device_id = ${b.deviceId} AND revoked_at IS NULL`);
    });
    return registrationOptions({ rpName: 'Perfil Alto', origin: origin(), userId: uuidToBytes(b.borrowerId), userName: b.phoneHint, userDisplayName: b.phoneHint,
      challenge, residentKey: 'preferred', attachment: 'platform', excludeCredentialIds: existing.map((x) => x.credential_id) });
  }

  async function register(c: Context<AppEnv>, response: unknown): Promise<void> {
    const b = requireRegisterStepUp(c);
    const sent = clientChallenge(response);
    if (!sent) throw new AppError('auth.passkey_invalid', 400, 'err.auth.passkey_invalid');
    const plane = d.plane();
    const now = d.clock.now();
    const ch = await plane.db.withRole('app_borrower', b.claims(), (tx) => tx.maybeOne<{ id: Uuid; challenge: Buffer }>(
      sql`SELECT id, challenge FROM borrower_webauthn_challenges WHERE borrower_id = ${b.borrowerId} AND device_id = ${b.deviceId} AND purpose = 'register'
        AND challenge = ${sent} AND used_at IS NULL AND expires_at > ${now}`));
    if (!ch) throw new AppError('auth.passkey_invalid', 400, 'err.auth.passkey_invalid');
    const cred = await verifyRegistration({ response, challenge: ch.challenge, origin: origin() });
    if (!cred) throw new AppError('auth.passkey_invalid', 400, 'err.auth.passkey_invalid');
    await plane.db.withRole('app_borrower', b.claims(), async (tx) => {
      await tx.execute(sql`UPDATE borrower_webauthn_challenges SET used_at = ${now} WHERE id = ${ch.id}`);
      await useStepUp(tx, c.var.stepUp as NonNullable<AppEnv['Variables']['stepUp']>, now);
    });
    await plane.db.withRole('app_auth', authClaims(c), async (tx) => {
      await tx.execute(sql`INSERT INTO borrower_passkeys (id, borrower_id, device_id, credential_id, public_key, sign_count, aaguid, backed_up, created_at)
        VALUES (${d.ids.uuid()}, ${b.borrowerId}, ${b.deviceId}, ${cred.credentialId}, ${cred.publicKey}, ${cred.counter}, ${cred.aaguid}, ${cred.backedUp}, ${now})`);
      await d.audit.append(tx, { action: 'auth.borrower.passkey_registered', outcome: 'success', actor: { type: 'borrower', id: b.borrowerId },
        subjectBorrowerId: b.borrowerId, details: { device_id: b.deviceId } });
    });
  }

  /** Options for "Entrar con huella" on this device: only the passkeys of the device rows bound to this cookie. */
  async function loginOptions(c: Context<AppEnv>): Promise<unknown> {
    const secret = readDeviceSecret(c);
    if (!secret) throw new AppError('auth.passkey_invalid', 400, 'err.auth.passkey_invalid');
    const devHash = deviceHashOf(d, secret);
    const challenge = newChallenge();
    const now = d.clock.now();
    const creds = await d.plane().db.withRole('app_auth', authClaims(c), async (tx) => {
      const rows = await tx.query<{ credential_id: Buffer; borrower_id: string; device_id: Uuid }>(sql`SELECT p.credential_id, p.borrower_id, p.device_id
        FROM borrower_passkeys p JOIN borrower_devices dv ON dv.id = p.device_id
        WHERE dv.device_hash = ${devHash} AND dv.status <> 'revoked' AND dv.revoked_at IS NULL AND p.revoked_at IS NULL`);
      for (const r of rows) {
        await tx.execute(sql`INSERT INTO borrower_webauthn_challenges (id, borrower_id, device_id, purpose, challenge, expires_at)
          VALUES (${d.ids.uuid()}, ${r.borrower_id}, ${r.device_id}, 'authenticate', ${challenge}, ${new Date(now.getTime() + CHALLENGE_TTL_MS)})`);
      }
      return rows;
    });
    if (creds.length === 0) throw new AppError('auth.passkey_invalid', 400, 'err.auth.passkey_invalid');
    return authenticationOptions({ origin: origin(), challenge, allowCredentialIds: creds.map((x) => x.credential_id) });
  }

  /** Verifies a login assertion for this device; returns the borrower and device, or null. */
  async function verifyLogin(c: Context<AppEnv>, response: unknown): Promise<{ borrowerId: string; deviceId: Uuid } | null> {
    const credId = assertionCredentialId(response);
    const sent = clientChallenge(response);
    const secret = readDeviceSecret(c);
    if (!credId || !sent || !secret) return null;
    const devHash = deviceHashOf(d, secret);
    const now = d.clock.now();
    const plane = d.plane();
    const row = await plane.db.withRole('app_auth', authClaims(c), (tx) => tx.maybeOne<{ id: Uuid; borrower_id: string; device_id: Uuid; public_key: Buffer;
      sign_count: number; challenge_id: Uuid; challenge: Buffer }>(sql`SELECT p.id, p.borrower_id, p.device_id, p.public_key, p.sign_count, ch.id AS challenge_id, ch.challenge
      FROM borrower_passkeys p JOIN borrower_devices dv ON dv.id = p.device_id
      JOIN borrower_webauthn_challenges ch ON ch.device_id = p.device_id AND ch.purpose = 'authenticate' AND ch.challenge = ${sent} AND ch.used_at IS NULL AND ch.expires_at > ${now}
      WHERE p.credential_id = ${credId} AND p.revoked_at IS NULL AND dv.device_hash = ${devHash} AND dv.status <> 'revoked' AND dv.revoked_at IS NULL`));
    if (!row) return null;
    const ok = await verifyAssertion({ response, challenge: row.challenge, origin: origin(), credential: { id: credId, publicKey: row.public_key, counter: Number(row.sign_count) } });
    await plane.db.withRole('app_auth', authClaims(c), async (tx) => {
      await tx.execute(sql`UPDATE borrower_webauthn_challenges SET used_at = ${now} WHERE id = ${row.challenge_id}`);
      if (ok) await tx.execute(sql`UPDATE borrower_passkeys SET sign_count = ${ok.newCounter}, last_used_at = ${now} WHERE id = ${row.id}`);
    });
    return ok ? { borrowerId: row.borrower_id, deviceId: row.device_id } : null;
  }

  return { registrationOptions: registrationOptionsFor, register, loginOptions, verifyLogin };
}
