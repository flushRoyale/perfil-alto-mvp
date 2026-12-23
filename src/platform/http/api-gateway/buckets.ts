// Control-plane token buckets for the lender API (§8.7): ctl_gateway may S/I/U rate_limit_buckets. Per client
// (token endpoint, reads, writes), per consent (reads per hour) and the auth-failure counter that blocks a client
// for 15 minutes after 20 failures in 5 minutes (A20).
import type { Tx } from '../../../contracts/platform.ts';
import { sql } from '../../db/sql.ts';

export interface BucketResult { allowed: boolean; retryAfterS: number; remaining: number; resetS: number; limit: number }

/** Takes `cost` tokens from a bucket (created full on first use), on the given clock. */
export async function takeBucket(tx: Tx, key: string, capacity: number, refillPerSec: number, now: Date, cost = 1): Promise<BucketResult> {
  await tx.execute(sql`INSERT INTO rate_limit_buckets (bucket_key, tokens, capacity, refill_per_sec, updated_at)
    VALUES (${key}, ${capacity}::double precision, ${capacity}::int, ${refillPerSec}::double precision, ${now}) ON CONFLICT (bucket_key) DO NOTHING`);
  const b = await tx.one<{ tokens: number; updated_at: Date }>(sql`SELECT tokens, updated_at FROM rate_limit_buckets WHERE bucket_key = ${key} FOR UPDATE`);
  const elapsed = Math.max(0, (now.getTime() - b.updated_at.getTime()) / 1000);
  const tokens = Math.min(capacity, Number(b.tokens) + elapsed * refillPerSec);
  const allowed = tokens >= cost;
  const left = allowed ? tokens - cost : tokens;
  await tx.execute(sql`UPDATE rate_limit_buckets SET tokens = ${left}::double precision, capacity = ${capacity}::int, refill_per_sec = ${refillPerSec}::double precision,
    updated_at = ${new Date(Math.max(now.getTime(), b.updated_at.getTime()))} WHERE bucket_key = ${key}`);
  return {
    allowed, limit: capacity, remaining: Math.floor(left),
    retryAfterS: allowed ? 0 : Math.max(1, Math.ceil((cost - left) / refillPerSec)),
    resetS: Math.ceil((capacity - left) / refillPerSec),
  };
}

/** Peeks a bucket without taking (block checks). Null when it does not exist. */
export async function peekBucket(tx: Tx, key: string, now: Date): Promise<{ tokens: number } | null> {
  const b = await tx.maybeOne<{ tokens: number; capacity: number; refill_per_sec: number; updated_at: Date }>(
    sql`SELECT tokens, capacity, refill_per_sec, updated_at FROM rate_limit_buckets WHERE bucket_key = ${key}`);
  if (!b) return null;
  const elapsed = Math.max(0, (now.getTime() - b.updated_at.getTime()) / 1000);
  return { tokens: Math.min(Number(b.capacity), Number(b.tokens) + elapsed * Number(b.refill_per_sec)) };
}

/** Sets a block bucket (capacity 1, empty, refilling after `blockS`). */
export async function setBlock(tx: Tx, key: string, blockS: number, now: Date): Promise<void> {
  await tx.execute(sql`INSERT INTO rate_limit_buckets (bucket_key, tokens, capacity, refill_per_sec, updated_at) VALUES (${key}, 0, 1, ${1 / blockS}::double precision, ${now})
    ON CONFLICT (bucket_key) DO UPDATE SET tokens = 0, capacity = 1, refill_per_sec = ${1 / blockS}::double precision, updated_at = ${now}`);
}

export const API_LIMITS = {
  token: { capacity: 10, perMin: 30 },
  readBurst: 30,
  writeBurst: 20,
  perConsentPerHour: 60,
  authFailures: { capacity: 20, windowS: 300, blockS: 900 },
} as const;
