// Ledger verification library (§7.3, §18.4), shared by `npm run audit:verify` (tools/audit-verify.ts), the hourly
// consent.integrity_audit (checks 2, 7, 8, 9) and the console button /c/seguridad/auditoria/verificar. Reads as the
// plane's system role, in pages. Nine checks:
//   1 seq contiguity from 1 to head            2 leaf + record_hash recomputed, prev_hash linked
//   3 parsed payload = row columns (+ payload is canonical JCS)
//   4 checkpoints: Ed25519 signature (published kid), last_seq/head_hash at that seq, prev_checkpoint_hash continuity
//   5 WORM segments: SHA-256 = segment_sha256 and rows byte-identical to the database
//   6 witness copies (--witness) equal ours      7 consent replay = consent_state
//   8 no lender data_access outside its consent's active window (A12 logic)
//   9 ledger head (ledger_heads) = last row, and the latest checkpoint is not ahead of it
import fs from 'node:fs';
import path from 'node:path';
import type { Kms, ObjectStore } from '../../contracts/adapters.ts';
import type { Db } from '../../contracts/platform.ts';
import type { PlatformFieldCrypto } from '../crypto/field.ts';
import { sha256, sha256Hex } from '../crypto/hash.ts';
import { canonicalize } from '../crypto/jcs.ts';
import type { PlaneName } from '../db/db.ts';
import { sql } from '../db/sql.ts';
import { publishedCheckpoint, listCheckpoints, readArchived, type PublishedCheckpoint } from './archive.ts';
import { GENESIS_HASH, LEDGER_TABLE, ledgersOf, parseSegment, recordHash, segmentKey, type CheckpointPayload, type LedgerName } from './chain.ts';
import { SYSTEM_ROLE } from './checkpoint.ts';

export type VerifyCheck = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
export const CHECK_NAMES: { readonly [C in VerifyCheck]: string } = {
  1: 'seq contiguity', 2: 'hash chain', 3: 'payload = columns', 4: 'checkpoint', 5: 'WORM segment', 6: 'witness',
  7: 'consent replay', 8: 'access after consent end', 9: 'head vs checkpoint',
};

export interface VerifyFailure { plane: PlaneName; ledger: LedgerName; check: VerifyCheck; seq?: number; periodDate?: string; message: string }
export interface LedgerSummary { ledger: LedgerName; records: number; checkpoints: number; lastSeq: number; segmentsChecked: number; segmentsMissing: number }
export interface VerifyReport { ok: boolean; plane: PlaneName; ledgers: LedgerSummary[]; failures: VerifyFailure[] }

export interface VerifyOptions {
  db: Db;
  plane: PlaneName;
  /** Verifies checkpoint signatures by kid (the published ledger keys). */
  kms: Pick<Kms, 'verify'>;
  ledgers?: readonly LedgerName[];
  /** Check 5 needs the object store and FieldCrypto (segments are sealed under the system DEK archive). */
  objects?: ObjectStore;
  crypto?: PlatformFieldCrypto;
  /** Only checkpoints from this La Paz date on (checks 4-6). */
  from?: string;
  /** Directory with the witness's checkpoint copies: <dir>/<plane>/<ledger>/<date>.json (PublishedCheckpoint). */
  witnessDir?: string;
  /** Only these checks (default: all). */
  checks?: readonly VerifyCheck[];
  /** Stop at the first failure (default true). */
  stopAtFirst?: boolean;
  job?: string;
}

const PAGE = 2000;
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

class Stop extends Error {}

export async function verifyLedgers(o: VerifyOptions): Promise<VerifyReport> {
  const job = o.job ?? 'audit.verify';
  const role = SYSTEM_ROLE(o.plane);
  const checks = new Set<VerifyCheck>(o.checks ?? [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const stopAtFirst = o.stopAtFirst ?? true;
  const failures: VerifyFailure[] = [];
  const ledgers: LedgerSummary[] = [];
  const read = <R>(q: ReturnType<typeof sql>): Promise<readonly R[]> => o.db.withRole(role, { request_id: `req_${job}`, job }, (tx) => tx.query<R>(q));
  const fail = (f: Omit<VerifyFailure, 'plane'>): void => {
    failures.push({ plane: o.plane, ...f });
    if (stopAtFirst) throw new Stop();
  };

  try {
    for (const ledger of o.ledgers ?? ledgersOf(o.plane)) {
      const table = sql.ident(LEDGER_TABLE[ledger]);
      const summary: LedgerSummary = { ledger, records: 0, checkpoints: 0, lastSeq: 0, segmentsChecked: 0, segmentsMissing: 0 };
      ledgers.push(summary);
      const recordHashAt = new Map<number, Buffer>();
      // checks 1-3 over every row
      let expected = 1;
      let prev: Buffer = GENESIS_HASH;
      for (;;) {
        const rows = await read<Record<string, unknown> & { seq: number; payload_canonical: Buffer; prev_hash: Buffer; record_hash: Buffer }>(
          sql`SELECT * FROM ${table} WHERE seq >= ${expected} ORDER BY seq LIMIT ${PAGE}`);
        if (rows.length === 0) break;
        for (const r of rows) {
          const seq = Number(r.seq);
          if (checks.has(1) && seq !== expected) fail({ ledger, check: 1, seq: expected, message: `missing seq ${expected} (next is ${seq})` });
          if (checks.has(2)) {
            if (!r.prev_hash.equals(prev)) fail({ ledger, check: 2, seq, message: 'prev_hash does not link to the previous record' });
            if (!recordHash(r.prev_hash, r.payload_canonical).equals(r.record_hash)) fail({ ledger, check: 2, seq, message: 'record_hash mismatch' });
          }
          if (checks.has(3)) {
            const problem = payloadProblem(ledger, o.plane, r);
            if (problem) fail({ ledger, check: 3, seq, message: problem });
          }
          recordHashAt.set(seq, r.record_hash);
          prev = r.record_hash;
          expected = seq + 1;
          summary.records++;
          summary.lastSeq = seq;
        }
      }
      // check 9: ledger head
      const [head] = await read<{ last_seq: number; head_hash: Buffer }>(sql`SELECT last_seq, head_hash FROM ledger_heads WHERE ledger = ${ledger}`);
      if (checks.has(9) && head && (Number(head.last_seq) !== summary.lastSeq || !head.head_hash.equals(prev))) {
        fail({ ledger, check: 9, seq: summary.lastSeq, message: 'ledger head does not match the last record' });
      }
      // checks 4-6: checkpoints, segments, witness
      const cps = await listCheckpoints(o.db, o.plane, ledger, job);
      let prevPayload: Buffer | null = null;
      let latestLast = 0;
      for (const c of cps) {
        const p = JSON.parse(c.payload.toString('utf8')) as CheckpointPayload;
        latestLast = p.last_seq;
        const inRange = !o.from || c.periodDate >= o.from;
        if (checks.has(4) && inRange) {
          if (!o.kms.verify(c.keyId, c.payload, c.signature)) fail({ ledger, check: 4, periodDate: c.periodDate, message: `bad signature (kid ${c.keyId})` });
          const expectHead = p.last_seq === 0 ? GENESIS_HASH : recordHashAt.get(p.last_seq);
          if (!expectHead || expectHead.toString('hex') !== p.head_hash) fail({ ledger, check: 4, seq: p.last_seq, periodDate: c.periodDate, message: 'head_hash differs from the row at last_seq' });
          const expectPrev = (prevPayload ? sha256(prevPayload) : GENESIS_HASH).toString('hex');
          if (p.prev_checkpoint_hash !== expectPrev) fail({ ledger, check: 4, periodDate: c.periodDate, message: 'prev_checkpoint_hash breaks the checkpoint chain' });
        }
        if (checks.has(5) && inRange && o.objects && o.crypto) {
          const seg = await readArchived({ db: o.db, plane: o.plane, objects: o.objects, crypto: o.crypto, job }, segmentKey(o.plane, ledger, c.periodDate));
          if (!seg) {
            summary.segmentsMissing++;
          } else {
            summary.segmentsChecked++;
            if (sha256Hex(seg) !== p.segment_sha256) fail({ ledger, check: 5, periodDate: c.periodDate, message: 'segment SHA-256 differs from the checkpoint' });
            for (const row of parseSegment(seg)) {
              const db = recordHashAt.get(row.seq);
              if (!db || !db.equals(row.recordHash) || !recordHash(row.prevHash, row.payload).equals(row.recordHash)) {
                fail({ ledger, check: 5, seq: row.seq, periodDate: c.periodDate, message: 'segment row differs from the database' });
              }
            }
          }
        }
        if (checks.has(6) && inRange && o.witnessDir) {
          const file = path.join(o.witnessDir, o.plane, ledger, `${c.periodDate}.json`);
          if (fs.existsSync(file)) {
            const w = JSON.parse(fs.readFileSync(file, 'utf8')) as PublishedCheckpoint;
            const ours = publishedCheckpoint(c);
            if (w.payload_b64url !== ours.payload_b64url || w.signature_b64url !== ours.signature_b64url) {
              fail({ ledger, check: 6, periodDate: c.periodDate, message: 'the witness holds a different checkpoint' });
            }
          }
        }
        prevPayload = c.payload;
        summary.checkpoints++;
      }
      if (checks.has(9) && latestLast > summary.lastSeq) fail({ ledger, check: 9, seq: latestLast, message: 'the latest checkpoint is ahead of the ledger' });
      // check 7: consent replay
      if (ledger === 'consent' && checks.has(7)) await replayConsent(o, read, fail);
    }
    // check 8: lender access inside the consent window (data plane only)
    if (o.plane !== 'control' && checks.has(8)) {
      const bad = await read<{ seq: number; consent_id: string }>(sql`
        SELECT a.seq, a.consent_id FROM audit_events a LEFT JOIN consent_state s ON s.consent_id = a.consent_id
        WHERE a.category = 'data_access' AND a.actor_type IN ('lender_user', 'api_client')
          AND (s.consent_id IS NULL OR a.occurred_at < s.granted_at OR a.occurred_at >= s.expires_at
               OR (s.ended_at IS NOT NULL AND a.occurred_at >= s.ended_at))
        ORDER BY a.seq LIMIT 1`);
      if (bad[0]) fail({ ledger: 'audit', check: 8, seq: Number(bad[0].seq), message: `lender data access outside consent ${bad[0].consent_id}` });
    }
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
  }
  return { ok: failures.length === 0, plane: o.plane, ledgers, failures };
}

/** Check 3: the stored payload is canonical JCS and every column equals the payload. Returns the problem or null. */
function payloadProblem(ledger: LedgerName, plane: PlaneName, r: Record<string, unknown> & { payload_canonical: Buffer }): string | null {
  let p: Record<string, unknown>;
  try { p = JSON.parse(r.payload_canonical.toString('utf8')) as Record<string, unknown>; } catch { return 'payload is not JSON'; }
  if (canonicalize(p) !== r.payload_canonical.toString('utf8')) return 'payload is not canonical JCS';
  const cols = ledger === 'audit' ? auditColumnsAsPayload(plane, r) : consentColumnsAsRecord(r, p);
  const want = canonicalize(cols);
  const got = canonicalize(ledger === 'audit' ? p : pickConsent(p));
  return want === got ? null : 'payload differs from the row columns';
}

function auditColumnsAsPayload(plane: PlaneName, r: Record<string, unknown>): Record<string, unknown> {
  const b = (x: unknown): string | null => (x instanceof Uint8Array ? Buffer.from(x).toString('base64url') : null);
  const out: Record<string, unknown> = {
    v: 1, event_id: r.event_id, occurred_at: iso(r.occurred_at as Date), category: r.category, action: r.action, outcome: r.outcome,
    actor_type: r.actor_type, actor_id: r.actor_id ?? null, actor_org_id: r.actor_org_id ?? null, actor_label: r.actor_label ?? null,
    consent_id: r.consent_id ?? null, purpose_code: r.purpose_code ?? null, data_scopes: r.data_scopes, resource_type: r.resource_type ?? null,
    resource_id: r.resource_id ?? null, reason_code: r.reason_code ?? null, request_id: r.request_id ?? null, ip_hmac: b(r.ip_hmac),
    ua_family: r.ua_family ?? null, visible_to_borrower: r.visible_to_borrower, visibility_hold_until: iso((r.visibility_hold_until as Date | null) ?? null),
    details: r.details,
  };
  if (plane !== 'control') {
    out.subject_borrower_id = r.subject_borrower_id ?? null;
    out.reason_text_enc_sha256 = r.reason_text_enc instanceof Uint8Array ? sha256Hex(r.reason_text_enc) : null;
  }
  return out;
}

/** The record fields that consent_ledger mirrors in columns (§7.2). */
function pickConsent(p: Record<string, unknown>): Record<string, unknown> {
  const lender = (p.lender ?? {}) as Record<string, unknown>;
  const purpose = (p.purpose ?? {}) as Record<string, unknown>;
  const duration = (p.duration ?? {}) as Record<string, unknown>;
  const text = (p.text ?? {}) as Record<string, unknown>;
  const actor = (p.actor ?? {}) as Record<string, unknown>;
  const ts = (x: unknown): string | null => (typeof x === 'string' ? new Date(x).toISOString() : null);
  return {
    record_id: p.record_id, consent_id: p.consent_id, event_type: p.event_type, direction: p.direction, borrower_id: p.borrower_id,
    lender_id: lender.id, parent_consent_id: p.parent_consent_id ?? null, purpose_code: purpose.code, purpose_text_es: purpose.text_es,
    application_ref: purpose.application_ref ?? null, scope_tokens: p.scopes, duration_days: duration.days ?? null,
    one_application: duration.one_application ?? null, expires_at: ts(duration.expires_at), text_version: text.version,
    text_sha256: typeof text.sha256 === 'string' ? text.sha256.toLowerCase() : text.sha256, confirmation: p.confirmation, actor_type: actor.type, reason_code: p.reason_code ?? null,
    occurred_at: ts(p.occurred_at),
  };
}

function consentColumnsAsRecord(r: Record<string, unknown>, _p: Record<string, unknown>): Record<string, unknown> {
  return {
    record_id: r.record_id, consent_id: r.consent_id, event_type: r.event_type, direction: r.direction, borrower_id: r.borrower_id,
    lender_id: r.lender_id, parent_consent_id: r.parent_consent_id ?? null, purpose_code: r.purpose_code, purpose_text_es: r.purpose_text_es,
    application_ref: r.application_ref ?? null, scope_tokens: r.scope_tokens, duration_days: r.duration_days ?? null,
    one_application: r.one_application ?? null, expires_at: iso((r.expires_at as Date | null) ?? null), text_version: r.text_version,
    text_sha256: r.text_sha256 instanceof Uint8Array ? Buffer.from(r.text_sha256).toString('hex') : null, confirmation: r.confirmation,
    actor_type: r.actor_type, reason_code: r.reason_code ?? null, occurred_at: iso(r.occurred_at as Date),
  };
}

type Read = <R>(q: ReturnType<typeof sql>) => Promise<readonly R[]>;

/** Check 7: replaying the consent ledger reproduces consent_state exactly. */
async function replayConsent(o: VerifyOptions, read: Read, fail: (f: Omit<VerifyFailure, 'plane'>) => void): Promise<void> {
  const expected = new Map<string, Record<string, unknown>>();
  let after = 0;
  for (;;) {
    const rows = await read<{ seq: number; consent_id: string; event_type: string; borrower_id: string; lender_id: string; direction: string;
      parent_consent_id: string | null; purpose_code: string; application_ref: string | null; scope_tokens: string[]; text_version: string;
      expires_at: Date | null; occurred_at: Date; reason_code: string | null }>(
      sql`SELECT seq, consent_id, event_type, borrower_id, lender_id, direction, parent_consent_id, purpose_code, application_ref,
                 scope_tokens, text_version, expires_at, occurred_at, reason_code
          FROM consent_ledger WHERE seq > ${after} ORDER BY seq LIMIT ${PAGE}`);
    if (rows.length === 0) break;
    for (const r of rows) {
      after = Number(r.seq);
      if (r.event_type === 'granted') {
        expected.set(r.consent_id, { consent_id: r.consent_id, borrower_id: r.borrower_id, lender_id: r.lender_id, direction: r.direction,
          parent_consent_id: r.parent_consent_id, purpose_code: r.purpose_code, application_ref: r.application_ref, scope_tokens: r.scope_tokens,
          text_version: r.text_version, status: 'active', granted_at: iso(r.occurred_at), expires_at: iso(r.expires_at), ended_at: null,
          end_reason: null, granted_seq: after, last_seq: after });
        continue;
      }
      const s = expected.get(r.consent_id);
      if (!s || s.status !== 'active') { fail({ ledger: 'consent', check: 7, seq: after, message: `end event for a consent that is not active` }); continue; }
      s.status = r.event_type === 'completed' ? 'completed' : r.event_type;
      s.ended_at = iso(r.occurred_at); s.end_reason = r.reason_code; s.last_seq = after;
    }
  }
  const state = await read<Record<string, unknown> & { consent_id: string }>(sql`SELECT * FROM consent_state ORDER BY consent_id`);
  const norm = (x: Record<string, unknown>): string => canonicalize({
    ...x, granted_at: x.granted_at instanceof Date ? x.granted_at.toISOString() : x.granted_at,
    expires_at: x.expires_at instanceof Date ? x.expires_at.toISOString() : x.expires_at,
    ended_at: x.ended_at instanceof Date ? x.ended_at.toISOString() : x.ended_at,
    granted_seq: Number(x.granted_seq), last_seq: Number(x.last_seq),
  });
  for (const row of state) {
    const e = expected.get(row.consent_id);
    if (!e || norm(e) !== norm(row)) fail({ ledger: 'consent', check: 7, message: `consent_state differs from the ledger for ${row.consent_id}` });
    expected.delete(row.consent_id);
  }
  for (const id of expected.keys()) fail({ ledger: 'consent', check: 7, message: `consent ${id} missing from consent_state` });
}

/** Human summary line of a report (CLI and console). */
export function describeReport(r: VerifyReport): string {
  if (r.ok) return `${r.plane}: OK · ${r.ledgers.map((l) => `${l.ledger} ${l.records} records, ${l.checkpoints} checkpoints, last seq ${l.lastSeq}`).join(' · ')}`;
  const f = r.failures[0] as VerifyFailure;
  return `${r.plane}: FAILED · ledger ${f.ledger} · check ${f.check} (${CHECK_NAMES[f.check]})${f.seq !== undefined ? ` · seq ${f.seq}` : ''}${f.periodDate ? ` · ${f.periodDate}` : ''} · ${f.message}`;
}

