// Rate limiting (§19.6, §8.7, §16.3). Two stores:
//  - an in-memory LRU of token buckets in front of every listener (per IP day-prefix; no DB write during floods);
//  - rate_take() on the data plane (session, auth and business velocity keys; prefix by role: auth: brw: lnd: stf: pub:).
// A refused take surfaces as RateLimitedError (429 + Retry-After) through the error handler.
import type { MiddlewareHandler } from 'hono';
import { AppError } from '../../contracts/errors.ts';
import type { AppEnv } from '../../contracts/http.ts';
import type { Clock, Tx } from '../../contracts/platform.ts';
import { sql } from '../db/sql.ts';
import { normalizeIpPrefix } from '../crypto/normalize.ts';

/** 429 with Retry-After (and, for the API, RateLimit-* headers). */
export class RateLimitedError extends AppError {
  constructor(readonly retryAfterS: number, readonly limit?: { limit: number; remaining: number; resetS: number }) {
    super('rate_limited', 429, 'err.rate_limited', { retry_after: retryAfterS });
    this.name = 'RateLimitedError';
  }
}

export interface TakeResult { allowed: boolean; retryAfterS: number; remaining: number; resetS: number }

interface Bucket { tokens: number; updatedMs: number }

/** Token buckets in memory, least-recently-used eviction (max keys). Deterministic on the given clock. */
export class MemoryRateLimiter {
  readonly #m = new Map<string, Bucket>();
  constructor(private readonly clock: Clock, private readonly maxKeys = 10_000) {}

  take(key: string, capacity: number, refillPerSec: number, cost = 1): TakeResult {
    const now = this.clock.now().getTime();
    const b = this.#m.get(key) ?? { tokens: capacity, updatedMs: now };
    this.#m.delete(key);
    const tokens = Math.min(capacity, b.tokens + (Math.max(0, now - b.updatedMs) / 1000) * refillPerSec);
    const allowed = tokens >= cost;
    const left = allowed ? tokens - cost : tokens;
    this.#m.set(key, { tokens: left, updatedMs: Math.max(now, b.updatedMs) });
    while (this.#m.size > this.maxKeys) {
      const first = this.#m.keys().next().value as string;
      this.#m.delete(first);
    }
    const retryAfterS = allowed ? 0 : Math.max(1, Math.ceil((cost - left) / refillPerSec));
    return { allowed, retryAfterS, remaining: Math.floor(left), resetS: Math.ceil((capacity - left) / refillPerSec) };
  }

  reset(): void { this.#m.clear(); }
  get size(): number { return this.#m.size; }
}

/** Listener-wide limit (§19.6): 300 requests/min per IP prefix, burst 60. */
export const LISTENER_LIMIT = { capacity: 60, refillPerSec: 5 } as const;
export const BORROWER_SESSION_LIMIT = { capacity: 120, refillPerSec: 2 } as const;   // 120/min
export const ORG_SESSION_LIMIT = { capacity: 300, refillPerSec: 5 } as const;        // 300/min

export function ipPrefixOf(ip: string): string {
  try { return normalizeIpPrefix(ip); } catch { return 'unknown'; }
}

/** Front limiter per IP day-prefix (in memory). `ipOf` returns the client address (socket or trusted proxy). */
export function ipRateLimit(limiter: MemoryRateLimiter, ipOf: (c: Parameters<MiddlewareHandler<AppEnv>>[0]) => string,
  limit: { capacity: number; refillPerSec: number } = LISTENER_LIMIT): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const r = limiter.take(`ip:${c.var.appKind}:${ipPrefixOf(ipOf(c))}`, limit.capacity, limit.refillPerSec);
    if (!r.allowed) throw new RateLimitedError(r.retryAfterS);
    await next();
  };
}

/** rate_take() in the caller's transaction; the key prefix must match the role (auth: brw: lnd: stf: pub:). */
export async function rateTake(tx: Tx, key: string, capacity: number, refillPerSec: number, cost = 1): Promise<{ allowed: boolean; retryAfterS: number }> {
  const r = await tx.one<{ allowed: boolean; retry_after_s: number }>(
    sql`SELECT allowed, retry_after_s FROM rate_take(${key}, ${capacity}::int, ${refillPerSec}::double precision, ${cost}::int)`);
  return { allowed: r.allowed, retryAfterS: Number(r.retry_after_s) };
}

/** rateTake that throws RateLimitedError when refused. */
export async function rateTakeOrThrow(tx: Tx, key: string, capacity: number, refillPerSec: number, cost = 1): Promise<void> {
  const r = await rateTake(tx, key, capacity, refillPerSec, cost);
  if (!r.allowed) throw new RateLimitedError(r.retryAfterS);
}
