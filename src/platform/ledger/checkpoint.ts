// Signed daily checkpoints (§7.4, §18.3; job `ledger.checkpoint`, daily 00:05 La Paz + catch-up at boot).
// For every La Paz day up to yesterday without a checkpoint: the seq range recorded that day, its segment SHA-256,
// the head hash at the last seq and the previous checkpoint's hash are signed with the plane's Ed25519 `ledger`
// key and stored through checkpoint_append(), which re-checks contiguity and the head in the database.
// A day with no records still gets a checkpoint (empty segment). Signing happens outside transactions.
import type { Kms } from '../../contracts/adapters.ts';
import type { Db, Tx } from '../../contracts/platform.ts';
import type { IsoDate } from '../../contracts/primitives.ts';
import { addDays, laPazDate } from '../clock/index.ts';
import { sha256 } from '../crypto/hash.ts';
import { jcs } from '../crypto/jcs.ts';
import type { PlaneName } from '../db/db.ts';
import { sql } from '../db/sql.ts';
import { GENESIS_HASH, LEDGER_TABLE, buildSegment, laPazDayBounds, ledgersOf, type ChainRow, type CheckpointPayload, type LedgerName } from './chain.ts';

export const SYSTEM_ROLE = (plane: PlaneName): 'app_system' | 'ctl_system' => (plane === 'control' ? 'ctl_system' : 'app_system');
const PAGE = 2000;

/** Chain rows of a seq range (inclusive), read in pages so no transaction stays open long. */
export async function readChainRows(db: Db, plane: PlaneName, ledger: LedgerName, firstSeq: number, lastSeq: number, job: string): Promise<ChainRow[]> {
  const out: ChainRow[] = [];
  const table = sql.ident(LEDGER_TABLE[ledger]);
  for (let from = firstSeq; from <= lastSeq; from += PAGE) {
    const to = Math.min(lastSeq, from + PAGE - 1);
    const rows = await db.withRole(SYSTEM_ROLE(plane), { request_id: `req_${job}`, job }, (tx) =>
      tx.query<{ seq: number; payload_canonical: Buffer; prev_hash: Buffer; record_hash: Buffer }>(
        sql`SELECT seq, payload_canonical, prev_hash, record_hash FROM ${table} WHERE seq BETWEEN ${from} AND ${to} ORDER BY seq`));
    for (const r of rows) out.push({ seq: Number(r.seq), payload: r.payload_canonical, prevHash: r.prev_hash, recordHash: r.record_hash });
  }
  return out;
}

interface LastCheckpoint { periodDate: IsoDate; lastSeq: number; headHash: Buffer; payload: Buffer }

async function lastCheckpoint(tx: Tx, ledger: LedgerName): Promise<LastCheckpoint | null> {
  const r = await tx.maybeOne<{ period_date: string; last_seq: number; head_hash: Buffer; payload_canonical: Buffer }>(
    sql`SELECT period_date, last_seq, head_hash, payload_canonical FROM ledger_checkpoints WHERE ledger = ${ledger}
        ORDER BY period_date DESC LIMIT 1`);
  return r ? { periodDate: r.period_date as IsoDate, lastSeq: Number(r.last_seq), headHash: r.head_hash, payload: r.payload_canonical } : null;
}

export interface CreatedCheckpoint { ledger: LedgerName; periodDate: IsoDate; firstSeq: number; lastSeq: number; recordCount: number; checkpointSha256Hex: string }

/** Creates every missing checkpoint up to yesterday (La Paz) for the plane's ledgers. Idempotent. */
export async function createCheckpoints(o: { db: Db; plane: PlaneName; kms: Kms; now: Date; job?: string }): Promise<CreatedCheckpoint[]> {
  const job = o.job ?? 'ledger.checkpoint';
  const role = SYSTEM_ROLE(o.plane);
  const yesterday = addDays(laPazDate(o.now), -1);
  const created: CreatedCheckpoint[] = [];
  for (const ledger of ledgersOf(o.plane)) {
    const table = sql.ident(LEDGER_TABLE[ledger]);
    for (;;) {
      // 1. read the next day to close (read-only transaction)
      const plan = await o.db.withRole(role, { request_id: `req_${job}`, job }, async (tx) => {
        const prev = await lastCheckpoint(tx, ledger);
        let date: IsoDate;
        if (prev) {
          date = addDays(prev.periodDate, 1);
        } else {
          const first = await tx.one<{ t: Date | null }>(sql`SELECT min(recorded_at) AS t FROM ${table}`);
          date = first.t ? laPazDate(first.t) : yesterday;
          if (date > yesterday) date = yesterday;
        }
        if (date > yesterday) return null;
        const prevLast = prev?.lastSeq ?? 0;
        const { end } = laPazDayBounds(date);
        const r = await tx.one<{ last: number | null }>(
          sql`SELECT max(seq) AS last FROM ${table} WHERE seq > ${prevLast} AND recorded_at < ${end}`);
        const lastSeq = r.last === null ? prevLast : Number(r.last);
        return { date, prevLast, lastSeq, prevHead: prev?.headHash ?? GENESIS_HASH, prevPayload: prev?.payload ?? null };
      });
      if (!plan) break;
      // 2. segment + payload + signature outside the transaction
      const rows = await readChainRows(o.db, o.plane, ledger, plan.prevLast + 1, plan.lastSeq, job);
      const segment = buildSegment(rows);
      const head = rows.length ? (rows[rows.length - 1] as ChainRow).recordHash : plan.prevHead;
      const keyId = o.kms.sign('ledger', Buffer.alloc(0)).keyId;
      const payload: CheckpointPayload = {
        ledger, plane: o.plane, period_date: plan.date, first_seq: plan.prevLast + 1, last_seq: plan.lastSeq, record_count: rows.length,
        head_hash: head.toString('hex'), segment_sha256: segment.sha256Hex,
        prev_checkpoint_hash: (plan.prevPayload ? sha256(plan.prevPayload) : GENESIS_HASH).toString('hex'),
        created_at: o.now.toISOString(), key_id: keyId,
      };
      const bytes = jcs(payload);
      const sig = o.kms.sign('ledger', bytes);
      if (sig.keyId !== keyId) throw new Error('ledger signing key changed while signing');
      // 3. store (the DB re-checks contiguity, the previous hash and the head)
      const stored = await o.db.withRole(role, { request_id: `req_${job}`, job }, (tx) =>
        tx.one<{ o_checkpoint_hash: Buffer }>(sql`SELECT o_checkpoint_hash FROM checkpoint_append(${ledger}, ${bytes}, ${sig.signature})`));
      created.push({ ledger, periodDate: plan.date, firstSeq: payload.first_seq, lastSeq: payload.last_seq, recordCount: payload.record_count,
        checkpointSha256Hex: stored.o_checkpoint_hash.toString('hex') });
    }
  }
  return created;
}
