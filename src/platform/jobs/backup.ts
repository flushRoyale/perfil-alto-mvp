// Backups (§3.4 "backups", §3.5 backup.snapshot / backup.restore_test, §5.11, G07). Each plane's data directory is
// dumped (PGlite dumpDataDir, gzip tarball) and encrypted with the separate backup KEK (AES-256-GCM per file, AAD =
// plane + slot) into var/backups/<plane>/<slot>.pgdump.enc (0600, never overwritten); files older than 35 days are
// removed. The restore test decrypts the newest backup into a fresh in-memory database and checks it (schema, chain),
// then records gate G07 evidence (report in the WORM evidence bucket + launch_gate_evidence row).
import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { ObjectStore } from '../../contracts/adapters.ts';
import type { Db } from '../../contracts/platform.ts';
import { RETENTION } from '../config/retention.ts';
import type { PlatformFieldCrypto } from '../crypto/field.ts';
import { b64url, sha256, sha256Hex } from '../crypto/hash.ts';
import { jcs } from '../crypto/jcs.ts';
import { createDb, type PlaneName, type PlatformDb } from '../db/db.ts';
import { restoredDbFacts } from '../db/inspect.ts';
import { openPglite } from '../db/pglite.ts';
import { sql } from '../db/sql.ts';
import { verifyLedgers } from '../ledger/verify.ts';
import { assertVaultPermissions } from '../kms/vault.ts';

const MAGIC = Buffer.from('PABK1', 'ascii');
const FILE_RE = /^(\d{8}T\d{4}Z)\.pgdump\.enc$/;

export interface BackupKek { version: number; key: Buffer }

/** Reads a backup KEK version from <vaultRoot>/backup (permission-checked like every vault read). */
export function readBackupKekVersion(vaultRoot: string, version?: number): BackupKek {
  const dir = path.join(vaultRoot, 'backup');
  assertVaultPermissions(dir);
  const versions = fs.readdirSync(dir).map((f) => /^backup-kek\.v(\d+)\.key$/.exec(f)).filter((m): m is RegExpExecArray => m !== null).map((m) => Number(m[1]));
  const v = version ?? Math.max(0, ...versions);
  if (!versions.includes(v)) throw new Error(`backup KEK v${v} missing (run npm run setup)`);
  const key = fs.readFileSync(path.join(dir, `backup-kek.v${v}.key`));
  if (key.length !== 32) throw new Error('backup KEK must be 32 bytes');
  return { version: v, key };
}

/** 15-minute slot of an instant, e.g. 20261012T1415Z (the run key of backup.snapshot). */
export function backupSlot(at: Date): string {
  const iso = new Date(Math.floor(at.getTime() / 900_000) * 900_000).toISOString();   // YYYY-MM-DDTHH:MM:00.000Z
  return `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}Z`;
}

const aad = (plane: PlaneName, slot: string): Buffer => Buffer.from(`backup|${plane}|${slot}`, 'utf8');

export function encryptBackup(kek: BackupKek, plane: PlaneName, slot: string, plain: Uint8Array): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', kek.key, iv);
  c.setAAD(aad(plane, slot));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  const v = Buffer.alloc(2);
  v.writeUInt16BE(kek.version);
  return Buffer.concat([MAGIC, v, iv, ct, c.getAuthTag()]);
}

export function decryptBackup(vaultRoot: string, plane: PlaneName, slot: string, file: Uint8Array): Buffer {
  const buf = Buffer.from(file);
  if (buf.length < MAGIC.length + 2 + 12 + 16 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('not a backup file');
  const version = buf.readUInt16BE(MAGIC.length);
  const kek = readBackupKekVersion(vaultRoot, version);
  const iv = buf.subarray(MAGIC.length + 2, MAGIC.length + 14);
  const tag = buf.subarray(buf.length - 16);
  const d = createDecipheriv('aes-256-gcm', kek.key, iv);
  d.setAAD(aad(plane, slot));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(buf.subarray(MAGIC.length + 14, buf.length - 16)), d.final()]);
}

const planeDirName = (plane: PlaneName): string => plane.toLowerCase();

export interface SnapshotResult { plane: PlaneName; slot: string; file: string; bytes: number; created: boolean; removed: number }

/** Dumps and encrypts one plane (idempotent per slot: an existing file is kept). */
export async function snapshotPlane(o: { db: PlatformDb; plane: PlaneName; backupsDir: string; vaultRoot: string; now: Date }): Promise<SnapshotResult> {
  const dir = path.join(o.backupsDir, planeDirName(o.plane));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const slot = backupSlot(o.now);
  const file = path.join(dir, `${slot}.pgdump.enc`);
  let created = false;
  let bytes = 0;
  if (!fs.existsSync(file)) {
    const dump = Buffer.from(await (await o.db.dump()).arrayBuffer());
    const enc = encryptBackup(readBackupKekVersion(o.vaultRoot), o.plane, slot, dump);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, enc, { mode: 0o600 });
    fs.renameSync(tmp, file);
    created = true;
    bytes = enc.length;
  } else {
    bytes = fs.statSync(file).size;
  }
  // 35 d rolling (§4.8)
  let removed = 0;
  const cutoff = o.now.getTime() - RETENTION.backupsDays * 86_400_000;
  for (const f of fs.readdirSync(dir)) {
    const m = FILE_RE.exec(f);
    if (!m) continue;
    const t = Date.parse(`${(m[1] as string).slice(0, 4)}-${(m[1] as string).slice(4, 6)}-${(m[1] as string).slice(6, 8)}T${(m[1] as string).slice(9, 11)}:${(m[1] as string).slice(11, 13)}:00Z`);
    if (t < cutoff) { fs.unlinkSync(path.join(dir, f)); removed++; }
  }
  return { plane: o.plane, slot, file, bytes, created, removed };
}

/** Newest backup file of a plane, or null. */
export function latestBackup(backupsDir: string, plane: PlaneName): { file: string; slot: string } | null {
  const dir = path.join(backupsDir, planeDirName(plane));
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).map((f) => FILE_RE.exec(f)).filter((m): m is RegExpExecArray => m !== null).map((m) => m[1] as string).sort();
  const slot = files[files.length - 1];
  return slot ? { file: path.join(dir, `${slot}.pgdump.enc`), slot } : null;
}

export interface RestoreReport {
  plane: PlaneName; slot: string; ok: boolean; migrations: number; tables: number; auditRecords: number; consentRecords: number;
  checks: string[]; durationMs: number;
}

/** Decrypts the newest backup of a plane into a fresh in-memory database and checks it. */
export async function restoreTest(o: { plane: PlaneName; backupsDir: string; vaultRoot: string; expectedMigrations?: number;
  kms: { verify(keyId: string, data: Uint8Array, sig: Uint8Array): boolean } }): Promise<RestoreReport> {
  const started = performance.now();
  const latest = latestBackup(o.backupsDir, o.plane);
  if (!latest) throw new Error(`no backup for ${o.plane}`);
  const plain = decryptBackup(o.vaultRoot, o.plane, latest.slot, fs.readFileSync(latest.file));
  const db = createDb(await openPglite({ loadDataDir: new Blob([plain]), relaxedDurability: true }), { plane: o.plane, launchMode: 'dev' });
  const checks: string[] = [];
  try {
    const facts = await restoredDbFacts(db);
    if (o.expectedMigrations !== undefined && facts.migrations !== o.expectedMigrations) checks.push(`migrations ${facts.migrations} != ${o.expectedMigrations}`);
    const report = await verifyLedgers({ db, plane: o.plane, kms: o.kms, checks: [1, 2, 3, 4, 9] });
    for (const f of report.failures) checks.push(`ledger ${f.ledger} check ${f.check}: ${f.message}`);
    const counts = Object.fromEntries(report.ledgers.map((l) => [l.ledger, l.records]));
    return { plane: o.plane, slot: latest.slot, ok: checks.length === 0, migrations: facts.migrations, tables: facts.tables,
      auditRecords: counts.audit ?? 0, consentRecords: counts.consent ?? 0, checks, durationMs: Math.round(performance.now() - started) };
  } finally {
    await db.close();
  }
}

/** Gate G07 evidence (§21.5): the restore report goes to the WORM evidence bucket and a launch_gate_evidence row. */
export async function recordRestoreEvidence(o: { controlDb: Db; controlObjects: ObjectStore; crypto: PlatformFieldCrypto; reports: readonly RestoreReport[];
  month: string; ids: { uuid(): string }; now: Date }): Promise<{ evidenceId: string; objectKey: string }> {
  const body = jcs({ kind: 'restore_test', month: o.month, created_at: o.now.toISOString(), reports: o.reports.map((r) => ({ ...r, checks: [...r.checks] })) });
  const objectKey = `G07/restore-test-${o.month}-${sha256Hex(body).slice(0, 12)}.json`;
  const sealed = await o.controlDb.withRole('ctl_system', { request_id: 'req_backup_restore', job: 'backup.restore_test' }, (tx) =>
    o.crypto.sealObject(tx, { bucket: 'evidence', key: objectKey, owner: { system: 'archive' }, plaintext: body }));
  if (!(await o.controlObjects.exists('evidence', objectKey))) {
    await o.controlObjects.put('evidence', objectKey, sealed.ciphertext, { sha256Hex: sealed.sha256Hex, contentType: 'application/json', dekWrapped: b64url.encode(sealed.dekWrapped) });
  }
  const evidenceId = o.ids.uuid();
  const ok = o.reports.every((r) => r.ok);
  await o.controlDb.withRole('ctl_system', { request_id: 'req_backup_restore', job: 'backup.restore_test' }, (tx) => tx.execute(sql`
    INSERT INTO launch_gate_evidence (id, gate_id, kind, title, object_key, sha256, added_by, added_at, note)
    VALUES (${evidenceId}, 'G07', 'test_run', ${`Prueba de restauración ${o.month}: ${ok ? 'correcta' : 'con fallas'}`}, ${objectKey},
      ${sha256(body)}, NULL, ${o.now}, ${ok ? null : 'Ver el informe: hubo diferencias'})`));
  return { evidenceId, objectKey };
}
