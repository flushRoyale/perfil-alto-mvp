// Pre-auth flows (§6.1): signup, login on a new device, recovery and phone change are server-side state machines
// in auth_flows (phone → otp_sent → otp_ok → done), named by the `__Host-pa_flow` cookie (rotated at the start).
// Signup runs the BotGuard on the submitted form (honeypot `sitio_web`, render token `_bt`, optional PoW `_pow`)
// and the signup velocity limits (A08: 3 per device per hour, 20 per IP prefix per 10 min, ×4 on an active signup
// day with a promoter ticket). The device rules: the signup device is `trusted` and consent-capable at once (unless
// it is already bound to another borrower: then `cooling_off` + fraud flag); every later device is `cooling_off`
// with consent_capable_at = bound_at + 24 h (DB CHECK floor) and triggers NEW_DEVICE_ALERT.
import type { Context } from 'hono';
import { AppError } from '../../../contracts/errors.ts';
import type { AppEnv } from '../../../contracts/http.ts';
import type { Tx } from '../../../contracts/platform.ts';
import type { BorrowerId, Uuid } from '../../../contracts/primitives.ts';
import type { AcquisitionChannel } from '../../../contracts/vocab.ts';
import { hashPin, pinPolicyViolation } from '../../crypto/pin.ts';
import { sha256 } from '../../crypto/hash.ts';
import { sql } from '../../db/sql.ts';
import { FLOW_COOKIES, flowToken, rotateFlow } from '../../http/flow.ts';
import { formatDateEs, formatTimeEs } from '../../i18n/es.ts';
import { rateTake, RateLimitedError } from '../../security/rateLimit.ts';
import { BOT_TOKEN_FIELD, HONEYPOT_FIELD, POW_FIELD } from '../../security/botGuard.ts';
import { normalizePhoneBo, ValidationError } from '../../validation/index.ts';
import { authClaims, ipHmacOf, keyHex, systemClaims, uaFamily, type BorrowerAuthDeps } from './deps.ts';
import type { createPinChecker } from './pin.ts';
import { createSession, deviceHashOf, ensureDeviceSecret, readDeviceSecret, rotateDeviceSecret } from './sessions.ts';

export const FLOW_TTL_MS = 2 * 3_600_000;
export type FlowKind = 'signup' | 'login_new_device' | 'recovery' | 'phone_change';

export class BotRefusedError extends AppError {
  constructor(readonly reason: string) { super('rate_limited', 429, 'err.rate_limited', { reason }); this.name = 'BotRefusedError'; }
}

export interface FlowRow {
  id: Uuid; kind: FlowKind; state: 'phone' | 'otp_sent' | 'otp_ok' | 'pin' | 'done' | 'abandoned'; phone_bidx: Buffer | null; phone_enc: Buffer | null;
  device_hash: Buffer | null; borrower_id: BorrowerId | null; otp_challenge_id: Uuid | null; acquisition: { channel: AcquisitionChannel; ref: string | null } | null;
  expires_at: Date;
}

const FLOW = FLOW_COOKIES.web!;

/** The live flow of this browser (cookie → flow_token_hash), or null. */
export async function currentFlow(d: BorrowerAuthDeps, c: Context<AppEnv>, tx: Tx): Promise<FlowRow | null> {
  const tok = flowToken(c, FLOW);
  if (!tok) return null;
  const f = await tx.maybeOne<FlowRow>(sql`SELECT id, kind, state, phone_bidx, phone_enc, device_hash, borrower_id, otp_challenge_id, acquisition, expires_at
    FROM auth_flows WHERE flow_token_hash = ${sha256(tok)}`);
  if (!f || f.expires_at <= d.clock.now() || f.state === 'done' || f.state === 'abandoned') return null;
  return f;
}

export function createFlows(d: BorrowerAuthDeps, pin: ReturnType<typeof createPinChecker>) {
  async function botCheck(c: Context<AppEnv>): Promise<void> {
    const type = (c.req.header('content-type') ?? '').toLowerCase();
    const form = type.includes('form') ? await c.req.parseBody() : {};
    const field = (k: string): string | undefined => (typeof form[k] === 'string' ? (form[k] as string) : undefined);
    const r = d.botGuard.check({ formId: 'signup', renderToken: field(BOT_TOKEN_FIELD) ?? '', honeypot: field(HONEYPOT_FIELD), ...(field(POW_FIELD) ? { pow: field(POW_FIELD) as string } : {}) });
    if (!r.ok) throw new BotRefusedError(r.reason);
  }

  async function signupVelocity(c: Context<AppEnv>, tx: Tx, devHash: Buffer, acquisition?: { channel: AcquisitionChannel; ref: string | null }): Promise<void> {
    let mult = 1;
    if (acquisition?.channel === 'gremio_day' && acquisition.ref) {
      const day = await tx.maybeOne<{ velocity_multiplier: number }>(sql`SELECT velocity_multiplier FROM signup_days WHERE status = 'active' AND day = ${d.clock.today()}::date
        ORDER BY velocity_multiplier DESC LIMIT 1`);
      if (day) mult = day.velocity_multiplier;
    }
    const ip = ipHmacOf(d, c);
    for (const [key, cap, perSec] of [[`auth:signup:dev:${keyHex(devHash)}`, 3 * mult, (3 * mult) / 3600], [`auth:signup:ip:${keyHex(ip)}`, 20 * mult, (20 * mult) / 600]] as const) {
      const t = await rateTake(tx, key, cap, perSec);
      if (!t.allowed) {
        tx.afterCommit(() => { void d.alerts?.raise({ rule: 'A08', severity: 'medium', dedupeKey: `signup:${key.split(':')[2]}:${d.clock.today()}`, subject: { scope: key.split(':')[2] as string } }).catch(() => {}); });
        throw new RateLimitedError(t.retryAfterS);
      }
    }
  }

  async function start(c: Context<AppEnv>, kind: FlowKind, input: { phoneE164: string; acquisition?: { channel: AcquisitionChannel; ref: string | null } }): Promise<{ flowId: Uuid }> {
    const phone = normalizePhoneBo(input.phoneE164);
    if (!phone) throw new ValidationError([{ path: 'telefono', code: 'format' }]);
    if (kind === 'signup') await botCheck(c);
    const plane = d.plane();
    const secret = ensureDeviceSecret(c);
    const devHash = deviceHashOf(d, secret);
    const token = rotateFlow(c, FLOW, (x) => d.kms().hmac('session', x));
    const id = d.ids.uuid();
    const now = d.clock.now();
    await plane.db.withRole('app_auth', authClaims(c, id), async (tx) => {
      if (kind === 'signup') await signupVelocity(c, tx, devHash, input.acquisition);
      const bidx = d.crypto.bidxFor(plane.id, 'phone', phone);
      const existing = await tx.maybeOne<{ id: BorrowerId }>(sql`SELECT id FROM borrowers WHERE phone_bidx = ${bidx} AND status <> 'deleted'`);
      const enc = await d.crypto.seal(tx, { table: 'auth_flows', column: 'phone_enc', rowId: id, owner: { system: 'otp' } }, phone);
      await tx.execute(sql`INSERT INTO auth_flows (id, kind, flow_token_hash, phone_bidx, phone_enc, device_hash, borrower_id, state, acquisition, created_at,
          expires_at, ip_hmac)
        VALUES (${id}, ${kind}, ${sha256(token)}, ${bidx}, ${enc}, ${devHash}, ${kind === 'signup' ? null : existing?.id ?? null}, 'phone',
          ${input.acquisition ? { channel: input.acquisition.channel, ref: input.acquisition.ref } : null}::jsonb, ${now}, ${new Date(now.getTime() + FLOW_TTL_MS)},
          ${ipHmacOf(d, c)})`);
      if (kind === 'signup') {
        await tx.execute(sql`INSERT INTO device_events (device_hash, event, ip_hmac, occurred_at) VALUES (${devHash}, 'signup_started', ${ipHmacOf(d, c)}, ${now})`);
      }
    });
    c.set('flowId', id);
    return { flowId: id };
  }

  async function flowFor(c: Context<AppEnv>, tx: Tx, flowId: Uuid, kind: FlowKind): Promise<FlowRow> {
    const f = await currentFlow(d, c, tx);
    if (!f || f.id !== flowId || f.kind !== kind) throw new AppError('auth.otp_expired', 400, 'err.auth.otp_expired');
    if (f.state !== 'otp_ok') throw new AppError('auth.otp_invalid', 400, 'err.auth.otp_invalid');
    return f;
  }

  async function completeSignup(c: Context<AppEnv>, flowId: Uuid, newPin: string): Promise<{ borrowerId: BorrowerId }> {
    const plane = d.plane();
    const pre = await plane.db.withRole('app_auth', authClaims(c, flowId), async (tx) => {
      const f = await flowFor(c, tx, flowId, 'signup');
      const phone = await d.crypto.open<string>(tx, { table: 'auth_flows', column: 'phone_enc', rowId: f.id, owner: { system: 'otp' } }, f.phone_enc as Buffer);
      const taken = await tx.maybeOne(sql`SELECT 1 AS x FROM borrowers WHERE phone_bidx = ${f.phone_bidx} AND status <> 'deleted'`);
      return { f, phone, taken: taken !== null };
    });
    if (pre.taken) throw new AppError('conflict', 409, 'err.conflict');
    if (pinPolicyViolation(newPin, { phoneE164: pre.phone })) throw new AppError('auth.pin_weak', 400, 'err.auth.pin_weak');
    const borrowerId = d.ids.uuid() as BorrowerId;
    const key = await d.crypto.prepareBorrowerKey(plane.id, borrowerId);                  // KMS outside the tx
    const hash = await hashPin(newPin, { borrowerId, pepper: d.kms().pinPepper(), profile: d.pinProfile });   // Argon2 outside the tx
    const secret = readDeviceSecret(c) ?? rotateDeviceSecret(c);
    const devHash = deviceHashOf(d, secret);
    const now = d.clock.now();
    const deviceId = d.ids.uuid();
    const shared = await plane.db.withRole('app_auth', authClaims(c, flowId), async (tx) => {
      const phoneEnc = await d.crypto.sealWithPreparedKey(tx, key, { table: 'borrowers', column: 'phone_enc', rowId: borrowerId, owner: { borrowerId } }, pre.phone);
      const acq = pre.f.acquisition;
      await tx.execute(sql`INSERT INTO borrowers (id, status, is_synthetic, phone_enc, phone_bidx, onboarding_step, acquisition_channel, acquisition_ref, created_at, updated_at)
        VALUES (${borrowerId}, 'onboarding', ${d.launchMode !== 'pilot'}, ${phoneEnc}, ${pre.f.phone_bidx}, 'ci_front', ${acq?.channel ?? 'direct'}, ${acq?.ref ?? null}, ${now}, ${now})`);
      await d.crypto.storeBorrowerKey(tx, key);
      await tx.execute(sql`INSERT INTO borrower_credentials (borrower_id, pin_hash, pin_pepper_version, pin_set_at) VALUES (${borrowerId}, ${hash.hash}, ${hash.pepperVersion}, ${now})`);
      // one device may be consent-capable for only one borrower (§6.1): a second borrower on it starts cooling off
      const other = await tx.maybeOne(sql`SELECT 1 AS x FROM borrower_devices WHERE device_hash = ${devHash} AND borrower_id <> ${borrowerId}
        AND status <> 'revoked' AND revoked_at IS NULL LIMIT 1`);
      const capableAt = other ? new Date(now.getTime() + d.defaults.newDeviceCoolingOffHours * 3_600_000) : now;
      await tx.execute(sql`INSERT INTO borrower_devices (id, borrower_id, device_hash, status, first_device, bound_at, consent_capable_at, ua_family, last_seen_at)
        VALUES (${deviceId}, ${borrowerId}, ${devHash}, ${other ? 'cooling_off' : 'trusted'}, true, ${now}, ${capableAt}, ${uaFamily(c.req.header('user-agent'))}, ${now})`);
      await tx.execute(sql`INSERT INTO device_events (device_hash, borrower_id, event, ip_hmac, occurred_at) VALUES (${devHash}, ${borrowerId}, 'bound', ${ipHmacOf(d, c)}, ${now})`);
      await createSession(d, c, tx, { borrowerId, deviceId, authMethod: 'otp+pin' });
      await tx.execute(sql`UPDATE auth_flows SET state = 'done', completed_at = ${now}, borrower_id = ${borrowerId} WHERE id = ${flowId}`);
      await d.events.emit(tx, 'borrower.signed_up', { borrower_id: borrowerId, acquisition_channel: acq?.channel ?? 'direct', promoter_ticket_id: null });
      await d.events.emit(tx, 'borrower.device_bound', { borrower_id: borrowerId, device_id: deviceId, first_device: true });
      await d.audit.append(tx, { action: 'auth.borrower.signup', outcome: 'success', actor: { type: 'borrower', id: borrowerId }, subjectBorrowerId: borrowerId,
        details: { acquisition_channel: acq?.channel ?? 'direct' } });
      await d.audit.append(tx, { action: 'auth.borrower.device_bound', outcome: 'success', actor: { type: 'borrower', id: borrowerId }, subjectBorrowerId: borrowerId,
        details: { device_id: deviceId, first_device: true } });
      return other !== null;
    });
    if (shared && d.fraud) {
      await d.fraud.raise({ borrowerId, code: 'consent_device_velocity', severity: 'medium', evidence: { device_id: deviceId } }).catch((e: unknown) => d.log?.error('auth.fraud_flag_failed', { borrower_id: borrowerId }, e));
    }
    return { borrowerId };
  }

  async function completeNewDeviceLogin(c: Context<AppEnv>, flowId: Uuid, pinValue: string): Promise<{ borrowerId: BorrowerId }> {
    const plane = d.plane();
    const pre = await plane.db.withRole('app_auth', authClaims(c, flowId), async (tx) => {
      const f = await flowFor(c, tx, flowId, 'login_new_device');
      const b = await tx.maybeOne<{ id: BorrowerId }>(sql`SELECT id FROM borrowers WHERE phone_bidx = ${f.phone_bidx} AND status NOT IN ('deleted', 'locked')`);
      return { f, borrowerId: b?.id ?? null };
    });
    if (!pre.borrowerId) throw new AppError('auth.pin_invalid', 400, 'err.auth.pin_invalid');   // no account: same answer as a wrong PIN
    let secret = readDeviceSecret(c) ?? rotateDeviceSecret(c);
    let devHash = deviceHashOf(d, secret);
    const r = await pin.check(c, { borrowerId: pre.borrowerId, pin: pinValue, deviceHash: devHash });
    if (!r.ok) {
      if (r.reason === 'locked') throw new AppError('auth.locked', 403, 'err.auth.locked');
      if (r.reason === 'requires_recovery') throw new AppError('auth.requires_recovery', 403, 'err.auth.requires_recovery');
      throw new AppError('auth.pin_invalid', 400, 'err.auth.pin_invalid');
    }
    const borrowerId = pre.borrowerId;
    const now = d.clock.now();
    const existing = await plane.db.withRole('app_auth', authClaims(c, flowId), (tx) => tx.maybeOne<{ id: Uuid; status: string; revoked_at: Date | null }>(
      sql`SELECT id, status, revoked_at FROM borrower_devices WHERE borrower_id = ${borrowerId} AND device_hash = ${devHash}`));
    if (existing && (existing.status === 'revoked' || existing.revoked_at)) {
      secret = rotateDeviceSecret(c);                                 // a revoked binding is never revived: new device secret
      devHash = deviceHashOf(d, secret);
    }
    const reuse = existing && existing.status !== 'revoked' && !existing.revoked_at ? existing.id : null;
    const deviceId = reuse ?? d.ids.uuid();
    await plane.db.withRole('app_auth', authClaims(c, flowId), async (tx) => {
      if (!reuse) {
        await tx.execute(sql`INSERT INTO borrower_devices (id, borrower_id, device_hash, status, first_device, bound_at, consent_capable_at, ua_family, last_seen_at)
          VALUES (${deviceId}, ${borrowerId}, ${devHash}, 'cooling_off', false, ${now}, ${new Date(now.getTime() + d.defaults.newDeviceCoolingOffHours * 3_600_000)},
            ${uaFamily(c.req.header('user-agent'))}, ${now})`);
        await tx.execute(sql`INSERT INTO device_events (device_hash, borrower_id, event, ip_hmac, occurred_at) VALUES (${devHash}, ${borrowerId}, 'bound', ${ipHmacOf(d, c)}, ${now})`);
        await d.events.emit(tx, 'borrower.device_bound', { borrower_id: borrowerId, device_id: deviceId, first_device: false });
        await d.audit.append(tx, { action: 'auth.borrower.device_bound', outcome: 'success', actor: { type: 'borrower', id: borrowerId }, subjectBorrowerId: borrowerId,
          details: { device_id: deviceId, first_device: false } });
      }
      await createSession(d, c, tx, { borrowerId, deviceId, authMethod: 'otp+pin' });
      await tx.execute(sql`UPDATE auth_flows SET state = 'done', completed_at = ${now}, borrower_id = ${borrowerId} WHERE id = ${flowId}`);
      await tx.execute(sql`INSERT INTO device_events (device_hash, borrower_id, event, ip_hmac, occurred_at) VALUES (${devHash}, ${borrowerId}, 'login', ${ipHmacOf(d, c)}, ${now})`);
      await d.audit.append(tx, { action: 'auth.borrower.login', outcome: 'success', actor: { type: 'borrower', id: borrowerId }, subjectBorrowerId: borrowerId,
        details: { auth_method: 'otp_pin', device_id: deviceId } });
    });
    if (!reuse) {
      // NEW_DEVICE_ALERT to the account phone (app_system: the notification row is the borrower's, not the device's)
      await plane.db.withRole('app_system', systemClaims(c, 'auth.new_device_alert'), async (tx) => {
        const link = await d.notify.shortLink(tx, borrowerId, '/s/mis-datos/telefonos');
        await d.notify.enqueue(tx, { templateId: 'NEW_DEVICE_ALERT', params: { date: formatDateEs(now), time: formatTimeEs(now), short_link: link },
          to: { borrowerId }, dedupeKey: `new_device:${deviceId}` });
      });
    }
    return { borrowerId };
  }

  return { start, completeSignup, completeNewDeviceLogin, currentFlow: (c: Context<AppEnv>, tx: Tx) => currentFlow(d, c, tx) };
}
