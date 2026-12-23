// OTP (§5.7, §6.1, §16.3): 6 digits from crypto.randomInt, stored only as codeHmac('otp:' + challengeId, code);
// valid 5 min (10 in contingency mode), 5 attempts per challenge, resend after 60 s (120 s in contingency). Send
// limits: 6 per phone per hour and 15 per day, 10 per device per hour, 30 per IP prefix per hour, and a global
// breaker of 500 per hour (new signups pause; existing-account OTPs continue; A09). The code goes out only as the
// OTP_CODE template (WhatsApp, SMS fallback), never logged.
import { randomInt } from 'node:crypto';
import type { Context } from 'hono';
import type { AppEnv } from '../../../contracts/http.ts';
import type { OtpPurpose, Tx } from '../../../contracts/platform.ts';
import type { BorrowerId, Uuid } from '../../../contracts/primitives.ts';
import { safeEqual } from '../../crypto/hash.ts';
import { sql } from '../../db/sql.ts';
import { normalizePhoneBo } from '../../validation/index.ts';
import { rateTake } from '../../security/rateLimit.ts';
import { flowToken } from '../../http/flow.ts';
import { FLOW_COOKIES } from '../../http/flow.ts';
import { sha256 } from '../../crypto/hash.ts';
import { authClaims, ipHmacOf, keyHex, type BorrowerAuthDeps } from './deps.ts';
import { deviceHashOf, readDeviceSecret } from './sessions.ts';

export const OTP_MAX_ATTEMPTS = 5;
export const OTP_GLOBAL_PER_HOUR = 500;

export interface OtpSendInput { purpose: OtpPurpose; phoneE164?: string; borrowerId?: BorrowerId; flowId?: Uuid; stepUpId?: Uuid }
export type OtpSendResult = { challengeId: Uuid; channel: 'whatsapp' | 'sms' } | { refused: 'rate_limited' | 'breaker_open' };
export type OtpVerifyResult = { ok: true } | { ok: false; reason: 'wrong' | 'expired' | 'too_many' };

interface ChallengeRow {
  id: Uuid; purpose: OtpPurpose; code_hmac: Buffer; attempts: number; max_attempts: number; expires_at: Date; consumed_at: Date | null;
  flow_id: Uuid | null; step_up_id: Uuid | null; borrower_id: BorrowerId | null;
}

export function createOtp(d: BorrowerAuthDeps) {
  const validityMs = (): number => (d.contingency?.() ? d.defaults.otp.contingencyValidityMinutes : d.defaults.otp.validityMinutes) * 60_000;
  const resendMs = (): number => (d.contingency?.() ? d.defaults.otp.contingencyResendSeconds : d.defaults.otp.resendSeconds) * 1000;

  async function phoneOf(tx: Tx, i: OtpSendInput): Promise<string | null> {
    if (i.phoneE164) return normalizePhoneBo(i.phoneE164);
    if (i.flowId && !i.borrowerId) {
      const f = await tx.maybeOne<{ phone_enc: Buffer | null }>(sql`SELECT phone_enc FROM auth_flows WHERE id = ${i.flowId} AND state IN ('phone', 'otp_sent')
        AND expires_at > ${d.clock.now()}`);
      if (!f?.phone_enc) return null;
      return d.crypto.open<string>(tx, { table: 'auth_flows', column: 'phone_enc', rowId: i.flowId, owner: { system: 'otp' } }, f.phone_enc);
    }
    if (!i.borrowerId) return null;
    const row = await tx.maybeOne<{ phone_enc: Buffer }>(sql`SELECT phone_enc FROM borrowers WHERE id = ${i.borrowerId} AND status <> 'deleted'`);
    if (!row) return null;
    return d.crypto.open<string>(tx, { table: 'borrowers', column: 'phone_enc', rowId: i.borrowerId, owner: { borrowerId: i.borrowerId } }, row.phone_enc);
  }

  async function send(c: Context<AppEnv>, i: OtpSendInput): Promise<OtpSendResult> {
    const plane = d.plane();
    const secret = readDeviceSecret(c);
    const devHash = secret ? deviceHashOf(d, secret) : null;
    const ip = ipHmacOf(d, c);
    const r = await plane.db.withRole('app_auth', authClaims(c, i.flowId), async (tx) => {
      const phone = await phoneOf(tx, i);
      if (!phone) return { refused: 'rate_limited' as const };
      const bidx = d.crypto.bidxFor(plane.id, 'phone', phone);
      const now = d.clock.now();
      // resend interval per flow / step-up
      if (i.flowId || i.stepUpId) {
        const last = await tx.maybeOne<{ created_at: Date }>(i.flowId
          ? sql`SELECT created_at FROM otp_challenges WHERE flow_id = ${i.flowId} ORDER BY created_at DESC LIMIT 1`
          : sql`SELECT created_at FROM otp_challenges WHERE step_up_id = ${i.stepUpId as Uuid} ORDER BY created_at DESC LIMIT 1`);
        if (last && now.getTime() - last.created_at.getTime() < resendMs()) return { refused: 'rate_limited' as const };
      }
      const global = await rateTake(tx, 'auth:otp:global', OTP_GLOBAL_PER_HOUR, OTP_GLOBAL_PER_HOUR / 3600);
      if (!global.allowed) {
        tx.afterCommit(() => { void d.alerts?.raise({ rule: 'A09', severity: 'high', dedupeKey: 'otp:global', subject: { scope: 'global' } }).catch(() => {}); });
        if (i.purpose === 'signup') return { refused: 'breaker_open' as const };
      }
      const limits: [string, number, number][] = [
        [`auth:otp:ph:${keyHex(bidx)}`, 6, 6 / 3600], [`auth:otp:phd:${keyHex(bidx)}`, 15, 15 / 86_400],
        [`auth:otp:ip:${keyHex(ip)}`, 30, 30 / 3600],
        ...(devHash ? [[`auth:otp:dev:${keyHex(devHash)}`, 10, 10 / 3600] as [string, number, number]] : []),
      ];
      for (const [key, cap, rate] of limits) {
        const t = await rateTake(tx, key, cap, rate);
        if (!t.allowed) {
          if (key.startsWith('auth:otp:ph:')) {
            tx.afterCommit(() => { void d.alerts?.raise({ rule: 'A09', severity: 'high', dedupeKey: `otp:phone:${keyHex(bidx)}`, subject: { scope: 'phone' } }).catch(() => {}); });
          }
          return { refused: 'rate_limited' as const };
        }
      }
      const id = d.ids.uuid();
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      const phoneEnc = await d.crypto.seal(tx, { table: 'otp_challenges', column: 'phone_enc', rowId: id, owner: { system: 'otp' } }, phone);
      await tx.execute(sql`INSERT INTO otp_challenges (id, purpose, phone_bidx, phone_enc, channel, code_hmac, borrower_id, flow_id, step_up_id,
          attempts, max_attempts, sends, last_sent_at, expires_at, created_at, ip_hmac)
        VALUES (${id}, ${i.purpose}, ${bidx}, ${phoneEnc}, 'whatsapp', ${d.crypto.codeHmacFor(plane.id, `otp:${id}`, code)}, ${i.borrowerId ?? null},
          ${i.flowId ?? null}, ${i.stepUpId ?? null}, 0, ${OTP_MAX_ATTEMPTS}, 1, ${now}, ${new Date(now.getTime() + validityMs())}, ${now}, ${ip})`);
      if (i.flowId) {
        await tx.execute(sql`UPDATE auth_flows SET otp_challenge_id = ${id}, state = 'otp_sent' WHERE id = ${i.flowId} AND state IN ('phone', 'otp_sent')`);
      }
      if (devHash) {
        await tx.execute(sql`INSERT INTO device_events (device_hash, borrower_id, event, ip_hmac, occurred_at) VALUES (${devHash}, ${i.borrowerId ?? null}, 'otp_sent', ${ip}, ${now})`);
      }
      await d.notify.enqueue(tx, { templateId: 'OTP_CODE', params: { otp: code },
        to: i.phoneE164 || !i.borrowerId ? { phoneE164: phone } : { borrowerId: i.borrowerId }, dedupeKey: `otp:${id}` });
      return { challengeId: id, channel: 'whatsapp' as const };
    });
    return r;
  }

  /** Verifies a code. A flow challenge needs this browser's flow cookie; a step-up challenge needs its session. */
  async function verify(c: Context<AppEnv>, challengeId: Uuid, code: string): Promise<OtpVerifyResult> {
    const plane = d.plane();
    return plane.db.withRole('app_auth', authClaims(c), async (tx) => {
      const ch = await tx.maybeOne<ChallengeRow>(sql`SELECT id, purpose, code_hmac, attempts, max_attempts, expires_at, consumed_at, flow_id, step_up_id, borrower_id
        FROM otp_challenges WHERE id = ${challengeId} FOR UPDATE`);
      if (!ch || ch.consumed_at) return { ok: false, reason: 'expired' } as const;
      if (ch.flow_id) {
        const tok = flowToken(c, FLOW_COOKIES.web!);
        const flow = tok ? await tx.maybeOne<{ id: Uuid }>(sql`SELECT id FROM auth_flows WHERE flow_token_hash = ${sha256(tok)}`) : null;
        if (!flow || flow.id !== ch.flow_id) return { ok: false, reason: 'expired' } as const;
      }
      if (ch.step_up_id) {
        const su = await tx.maybeOne<{ session_id: Uuid }>(sql`SELECT session_id FROM step_up_challenges WHERE id = ${ch.step_up_id}`);
        if (!su || su.session_id !== c.var.borrower?.sessionId) return { ok: false, reason: 'expired' } as const;
      }
      if (ch.borrower_id && c.var.borrower && ch.borrower_id !== c.var.borrower.borrowerId) return { ok: false, reason: 'expired' } as const;
      const now = d.clock.now();
      if (ch.expires_at <= now) return { ok: false, reason: 'expired' } as const;
      if (ch.attempts >= ch.max_attempts) return { ok: false, reason: 'too_many' } as const;
      const attempts = ch.attempts + 1;
      const good = /^\d{6}$/.test(code.trim()) && safeEqual(ch.code_hmac, d.crypto.codeHmacFor(plane.id, `otp:${ch.id}`, code.trim()));
      if (!good) {
        await tx.execute(sql`UPDATE otp_challenges SET attempts = ${attempts} WHERE id = ${ch.id}`);
        return { ok: false, reason: attempts >= ch.max_attempts ? 'too_many' : 'wrong' } as const;
      }
      await tx.execute(sql`UPDATE otp_challenges SET attempts = ${attempts}, consumed_at = ${now} WHERE id = ${ch.id}`);
      if (ch.flow_id) await tx.execute(sql`UPDATE auth_flows SET state = 'otp_ok' WHERE id = ${ch.flow_id} AND state = 'otp_sent' AND otp_challenge_id = ${ch.id}`);
      return { ok: true } as const;
    });
  }

  return { send, verify };
}
