// Hash-chain primitives shared by the checkpoint and archive jobs and the verifier (§7.3, §18.3):
//   leaf = SHA-256(payload_bytes), record_hash[n] = SHA-256(record_hash[n-1] ‖ leaf), record_hash[0] = 32 × 0x00.
// Daily segments (audit-archive/<plane>/<ledger>/<date>.jsonl) hold one JCS line per record:
//   {"payload":"<base64url>","prev_hash":"<hex>","record_hash":"<hex>","seq":n}\n
import type { IsoDate } from '../../contracts/primitives.ts';
import { addDays, laPazStartOfDay } from '../clock/index.ts';
import { sha256, sha256Hex } from '../crypto/hash.ts';
import { jcs } from '../crypto/jcs.ts';
import type { PlaneName } from '../db/db.ts';

export type LedgerName = 'audit' | 'consent';
/** Ledgers of a plane: control keeps only the audit chain (§18.3). */
export function ledgersOf(plane: PlaneName): readonly LedgerName[] {
  return plane === 'control' ? ['audit'] : ['audit', 'consent'];
}
/** Table holding a ledger's records. */
export const LEDGER_TABLE: { readonly [L in LedgerName]: 'audit_events' | 'consent_ledger' } = { audit: 'audit_events', consent: 'consent_ledger' };

export const GENESIS_HASH: Buffer = Buffer.alloc(32);

export function leafHash(payload: Uint8Array): Buffer {
  return sha256(payload);
}

export function recordHash(prev: Uint8Array, payload: Uint8Array): Buffer {
  return sha256(Buffer.concat([Buffer.from(prev), leafHash(payload)]));
}

export interface ChainRow { seq: number; payload: Buffer; prevHash: Buffer; recordHash: Buffer }

/** One segment line (JCS + LF). */
export function segmentLine(r: ChainRow): string {
  return `${jcs({ payload: r.payload, prev_hash: r.prevHash.toString('hex'), record_hash: r.recordHash.toString('hex'), seq: r.seq }).toString('utf8')}\n`;
}

/** The JSONL segment of a contiguous seq range and its SHA-256 (an empty day has an empty segment). */
export function buildSegment(rows: readonly ChainRow[]): { bytes: Buffer; sha256Hex: string } {
  const bytes = Buffer.from(rows.map(segmentLine).join(''), 'utf8');
  return { bytes, sha256Hex: sha256Hex(bytes) };
}

/** Parses a segment back into rows (verifier). Throws on a malformed line. */
export function parseSegment(bytes: Uint8Array): ChainRow[] {
  const text = Buffer.from(bytes).toString('utf8');
  if (text === '') return [];
  if (!text.endsWith('\n')) throw new Error('segment: missing final newline');
  return text.slice(0, -1).split('\n').map((line, i) => {
    const o = JSON.parse(line) as { payload?: unknown; prev_hash?: unknown; record_hash?: unknown; seq?: unknown };
    if (typeof o.payload !== 'string' || typeof o.prev_hash !== 'string' || typeof o.record_hash !== 'string' || typeof o.seq !== 'number') {
      throw new Error(`segment: malformed line ${i + 1}`);
    }
    return { seq: o.seq, payload: Buffer.from(o.payload, 'base64url'), prevHash: Buffer.from(o.prev_hash, 'hex'), recordHash: Buffer.from(o.record_hash, 'hex') };
  });
}

/** Signed checkpoint payload (§7.4). Hashes are lowercase hex; created_at is RFC 3339 with ms. */
export interface CheckpointPayload {
  ledger: LedgerName; plane: PlaneName; period_date: IsoDate; first_seq: number; last_seq: number; record_count: number;
  head_hash: string; segment_sha256: string; prev_checkpoint_hash: string; created_at: string; key_id: string;
}

/** WORM object keys inside the audit-archive bucket. */
export function segmentKey(plane: PlaneName, ledger: LedgerName, date: IsoDate | string): string {
  return `${plane}/${ledger}/${date}.jsonl`;
}
export function checkpointKey(plane: PlaneName, ledger: LedgerName, date: IsoDate | string): string {
  return `${plane}/${ledger}/checkpoints/${date}.json`;
}

/** [start, end) of a La Paz calendar day as instants. */
export function laPazDayBounds(date: IsoDate): { start: Date; end: Date } {
  return { start: laPazStartOfDay(date), end: laPazStartOfDay(addDays(date, 1)) };
}
