// BotGuard (§6.1 "Bot protection on signup", §1.2): hidden honeypot `sitio_web`, a signed form-render token valid
// 3 s – 2 h, and an optional hashcash proof-of-work escalation (off by default; 16 bits when on). No third-party
// CAPTCHA. Velocity limits (A08) live in the signup flow (auth/borrower/flows.ts).
import { randomBytes } from 'node:crypto';
import type { BotGuard } from '../../contracts/adapters.ts';
import type { Clock } from '../../contracts/platform.ts';
import { hmacSha256, safeEqual, sha256 } from '../crypto/hash.ts';

export const HONEYPOT_FIELD = 'sitio_web';
export const BOT_TOKEN_FIELD = '_bt';
export const POW_FIELD = '_pow';

export interface BotGuardOptions {
  /** HMAC key (from the vault, never config). */
  secret: Buffer;
  clock: Clock;
  minAgeMs?: number;
  maxAgeMs?: number;
  /** PoW escalation switch (runtime setting / A08 response); off by default. */
  powEnabled?: () => boolean;
  difficultyBits?: number;
}

const b64 = (b: Buffer): string => b.toString('base64url');

/** Leading zero bits of a hash (hashcash). */
export function leadingZeroBits(h: Buffer): number {
  let n = 0;
  for (const byte of h) {
    if (byte === 0) { n += 8; continue; }
    return n + Math.clz32(byte) - 24;
  }
  return n;
}

/** Brute-forces a PoW solution (tests, devtools; the browser does the same in JS). */
export function solvePow(challenge: string, difficultyBits: number): string {
  for (let i = 0; ; i++) {
    const s = i.toString(36);
    if (leadingZeroBits(sha256(`${challenge}:${s}`)) >= difficultyBits) return s;
  }
}

export interface PlatformBotGuard extends BotGuard {
  readonly honeypotField: string;
  readonly tokenField: string;
}

export function createBotGuard(o: BotGuardOptions): PlatformBotGuard {
  const minAge = o.minAgeMs ?? 3_000;
  const maxAge = o.maxAgeMs ?? 2 * 3_600_000;
  const bits = o.difficultyBits ?? 16;
  const mac = (s: string): string => b64(hmacSha256(o.secret, s).subarray(0, 18));

  // token: <form id>.<issued ms base36>.<nonce>.<mac>
  function verifyToken(formId: string, token: string): 'ok' | 'too_fast' | 'expired' {
    const parts = token.split('.');
    if (parts.length !== 4 || parts[0] !== formId) return 'expired';
    const [, ts, nonce, sig] = parts as [string, string, string, string];
    if (!/^[0-9a-z]{1,12}$/.test(ts) || !/^[A-Za-z0-9_-]{16}$/.test(nonce)) return 'expired';
    const want = mac(`bt|${formId}|${ts}|${nonce}`);
    if (!safeEqual(Buffer.from(sig), Buffer.from(want))) return 'expired';
    const age = o.clock.now().getTime() - Number.parseInt(ts, 36);
    if (age < minAge) return 'too_fast';
    if (age > maxAge) return 'expired';
    return 'ok';
  }

  function verifyPow(pow: string | undefined): 'ok' | 'pow_required' | 'pow_invalid' {
    if (!pow) return 'pow_required';
    const i = pow.lastIndexOf(':');
    if (i <= 0) return 'pow_invalid';
    const challenge = pow.slice(0, i);
    const parts = challenge.split('.');
    if (parts.length !== 3) return 'pow_invalid';
    const [ts, nonce, sig] = parts as [string, string, string];
    if (!safeEqual(Buffer.from(sig), Buffer.from(mac(`pow|${ts}|${nonce}`)))) return 'pow_invalid';
    const age = o.clock.now().getTime() - Number.parseInt(ts, 36);
    if (!(age >= 0 && age <= maxAge)) return 'pow_invalid';
    return leadingZeroBits(sha256(pow)) >= bits ? 'ok' : 'pow_invalid';
  }

  return {
    honeypotField: HONEYPOT_FIELD,
    tokenField: BOT_TOKEN_FIELD,
    renderToken(formId) {
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(formId)) throw new RangeError('bad form id');
      const ts = o.clock.now().getTime().toString(36);
      const nonce = b64(randomBytes(12));
      return `${formId}.${ts}.${nonce}.${mac(`bt|${formId}|${ts}|${nonce}`)}`;
    },
    check({ formId, renderToken, honeypot, pow }) {
      if (honeypot !== undefined && honeypot !== '') return { ok: false, reason: 'honeypot' };
      const t = verifyToken(formId, renderToken ?? '');
      if (t !== 'ok') return { ok: false, reason: t };
      if (o.powEnabled?.()) {
        const p = verifyPow(pow);
        if (p !== 'ok') return { ok: false, reason: p };
      }
      return { ok: true };
    },
    powChallenge() {
      if (!o.powEnabled?.()) return null;
      const ts = o.clock.now().getTime().toString(36);
      const nonce = b64(randomBytes(9));
      return { challenge: `${ts}.${nonce}.${mac(`pow|${ts}|${nonce}`)}`, difficultyBits: bits };
    },
  };
}
