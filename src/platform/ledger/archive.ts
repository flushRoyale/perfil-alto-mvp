// Write-once segments (§3.5 `audit.archive`, daily 00:15; §18.3). For every checkpointed day not archived yet: rebuild
// the segment from the database, require SHA-256 = the checkpoint's segment_sha256 (else alert A13 and write
// nothing), then put the sealed segment and the signed checkpoint JSON to the WORM bucket audit-archive (system DEK
// `archive`). An existing object makes the put a no-op (the run is idempotent).
import type { Kms, ObjectStore } from '../../contracts/adapters.ts';
import type { AlertService, Db } from '../../contracts/platform.ts';
import type { PlatformFieldCrypto } from '../crypto/field.ts';
import { b64url } from '../crypto/hash.ts';
import { jcs } from '../crypto/jcs.ts';
import type { PlaneName } from '../db/db.ts';
import { sql } from '../db/sql.ts';
import { buildSegment, checkpointKey, ledgersOf, segmentKey, type CheckpointPayload, type LedgerName } from './chain.ts';
import { SYSTEM_ROLE, readChainRows } from './checkpoint.ts';

/** The published / archived form of a checkpoint (also served at /.well-known/perfilalto-checkpoints/…, §7.4). */
export interface PublishedCheckpoint { payload: CheckpointPayload; payload_b64url: string; signature_b64url: string; key_id: string }

export interface StoredCheckpoint { ledger: LedgerName; periodDate: string; payload: Buffer; signature: Buffer; keyId: string }

export function publishedCheckpoint(c: StoredCheckpoint): PublishedCheckpoint {
  return { payload: JSON.parse(c.payload.toString('utf8')) as CheckpointPayload, payload_b64url: b64url.encode(c.payload),
    signature_b64url: b64url.encode(c.signature), key_id: c.keyId };
}

export async function listCheckpoints(db: Db, plane: PlaneName, ledger: LedgerName, job: string): Promise<StoredCheckpoint[]> {
  const rows = await db.withRole(SYSTEM_ROLE(plane), { request_id: `req_${job}`, job }, (tx) =>
    tx.query<{ period_date: string; payload_canonical: Buffer; signature: Buffer; key_id: string }>(
      sql`SELECT period_date, payload_canonical, signature, key_id FROM ledger_checkpoints WHERE ledger = ${ledger} ORDER BY period_date`));
  return rows.map((r) => ({ ledger, periodDate: r.period_date, payload: r.payload_canonical, signature: r.signature, keyId: r.key_id }));
}

/** Seals and puts one WORM object (owner: system DEK archive). */
async function putSealed(o: { db: Db; plane: PlaneName; objects: ObjectStore; crypto: PlatformFieldCrypto; job: string },
  key: string, plaintext: Uint8Array, contentType: string): Promise<void> {
  const sealed = await o.db.withRole(SYSTEM_ROLE(o.plane), { request_id: `req_${o.job}`, job: o.job }, (tx) =>
    o.crypto.sealObject(tx, { bucket: 'audit-archive', key, owner: { system: 'archive' }, plaintext }));
  await o.objects.put('audit-archive', key, sealed.ciphertext, { sha256Hex: sealed.sha256Hex, contentType, dekWrapped: b64url.encode(sealed.dekWrapped) });
}

export interface ArchiveResult { archived: { ledger: LedgerName; periodDate: string; records: number }[]; mismatches: { ledger: LedgerName; periodDate: string }[] }

export async function archiveSegments(o: {
  db: Db; plane: PlaneName; objects: ObjectStore; crypto: PlatformFieldCrypto; kms: Kms; alerts?: Pick<AlertService, 'raise'>; job?: string;
}): Promise<ArchiveResult> {
  const job = o.job ?? 'audit.archive';
  const out: ArchiveResult = { archived: [], mismatches: [] };
  for (const ledger of ledgersOf(o.plane)) {
    for (const c of await listCheckpoints(o.db, o.plane, ledger, job)) {
      const segKey = segmentKey(o.plane, ledger, c.periodDate);
      if (await o.objects.exists('audit-archive', segKey)) continue;
      const p = JSON.parse(c.payload.toString('utf8')) as CheckpointPayload;
      const rows = await readChainRows(o.db, o.plane, ledger, p.first_seq, p.last_seq, job);
      const segment = buildSegment(rows);
      if (segment.sha256Hex !== p.segment_sha256 || !o.kms.verify(c.keyId, c.payload, c.signature)) {
        out.mismatches.push({ ledger, periodDate: c.periodDate });
        await o.alerts?.raise({ rule: 'A13', severity: 'critical', dedupeKey: `${o.plane}:${ledger}:${c.periodDate}`,
          subject: { plane: o.plane, ledger, period_date: c.periodDate, check: 'segment' } });
        continue;
      }
      await putSealed({ ...o, job }, segKey, segment.bytes, 'application/jsonl');
      const cpKey = checkpointKey(o.plane, ledger, c.periodDate);
      if (!(await o.objects.exists('audit-archive', cpKey))) await putSealed({ ...o, job }, cpKey, jcs(publishedCheckpoint(c)), 'application/json');
      out.archived.push({ ledger, periodDate: c.periodDate, records: rows.length });
    }
  }
  return out;
}

/** Reads back one archived object (verifier). */
export async function readArchived(o: { db: Db; plane: PlaneName; objects: ObjectStore; crypto: PlatformFieldCrypto; job?: string }, key: string): Promise<Buffer | null> {
  if (!(await o.objects.exists('audit-archive', key))) return null;
  const { ciphertext, meta } = await o.objects.get('audit-archive', key);
  const job = o.job ?? 'audit.verify';
  const plain = await o.db.withRole(SYSTEM_ROLE(o.plane), { request_id: `req_${job}`, job }, (tx) => o.crypto.openObject(tx, {
    bucket: 'audit-archive', key, owner: { system: 'archive' }, ciphertext, sha256Hex: meta.sha256Hex,
    dekWrapped: b64url.decode(meta.dekWrapped ?? '') }));
  return Buffer.from(plain);
}
