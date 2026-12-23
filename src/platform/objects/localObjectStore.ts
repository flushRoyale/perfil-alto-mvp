// LocalObjectStore (§3.4, §4.5): the dev/test implementation of the ObjectStore contract on a per-plane directory,
// emulating S3 Object Lock (compliance mode) for the write-once buckets and lifecycle rules for the others.
// Objects are already encrypted by FieldCrypto.sealObject (per-object DEK); the store never sees plaintext.
//   <root>/<bucket>/data/<key>          ciphertext (WORM buckets: chmod 0444)
//   <root>/<bucket>/meta/<key>.json     sidecar {meta, ciphertextSha256, createdAt}
// put refuses an existing key (atomic create via link); delete refuses while retainUntil > now or legalHold on a
// WORM object; every get re-checks the ciphertext SHA-256 (IntegrityError on mismatch, A13); expire() applies the
// lifecycle (deleteAfter) of kyc-raw and uploads-staging.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { BucketName, ObjectMeta, ObjectStore } from '../../contracts/adapters.ts';
import { IntegrityError, ObjectExistsError, ObjectLockedError } from '../../contracts/errors.ts';
import type { Clock } from '../../contracts/platform.ts';
import { deleteAfterFor, retainUntilFor } from '../config/retention.ts';
import { sha256Hex } from '../crypto/hash.ts';

export const BUCKETS: readonly BucketName[] = ['documents', 'display', 'kyc-raw', 'certificates', 'audit-archive', 'exports',
  'repayment-files', 'uploads-staging', 'evidence'];
/** Write-once buckets (object lock, compliance mode). */
export const WORM_BUCKETS: ReadonlySet<BucketName> = new Set(['documents', 'certificates', 'audit-archive', 'exports', 'repayment-files', 'evidence']);
/** Lifecycle-delete buckets. */
export const LIFECYCLE_BUCKETS: ReadonlySet<BucketName> = new Set(['kyc-raw', 'uploads-staging']);

const KEY_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/;
const MAX_KEY = 512;

export class ObjectKeyError extends Error {
  constructor(key: string) { super(`invalid object key ${JSON.stringify(key.slice(0, 80))}`); this.name = 'ObjectKeyError'; }
}
export class ObjectNotFoundError extends Error {
  constructor(bucket: string, key: string) { super(`object not found: ${bucket}/${key}`); this.name = 'ObjectNotFoundError'; }
}

interface Sidecar { meta: ObjectMeta; ciphertextSha256: string; createdAt: string }

export interface LocalObjectStoreOptions {
  /** The plane's objects directory (config planes[].objectsDir / control.objectsDir). */
  root: string;
  clock: Clock;
}

export class LocalObjectStore implements ObjectStore {
  readonly root: string;
  readonly #clock: Clock;

  constructor(o: LocalObjectStoreOptions) {
    this.root = path.resolve(o.root);
    this.#clock = o.clock;
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
  }

  #paths(bucket: BucketName, key: string): { data: string; meta: string } {
    if (!BUCKETS.includes(bucket)) throw new ObjectKeyError(`${bucket}:${key}`);
    if (key.length > MAX_KEY || !KEY_RE.test(key) || key.split('/').some((s) => s === '.' || s === '..')) throw new ObjectKeyError(key);
    const base = path.join(this.root, bucket);
    return { data: path.join(base, 'data', ...key.split('/')), meta: `${path.join(base, 'meta', ...key.split('/'))}.json` };
  }

  #readSidecar(file: string, bucket: BucketName, key: string): Sidecar {
    if (!fs.existsSync(file)) throw new ObjectNotFoundError(bucket, key);
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Sidecar;
  }

  #writeFileAtomic(file: string, bytes: Uint8Array | string, mode: number, exclusive: boolean): void {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, bytes, { mode: 0o600 });
    try {
      if (exclusive) {
        try { fs.linkSync(tmp, file); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new ObjectExistsError(); throw e; }
      } else {
        fs.renameSync(tmp, file);
      }
      fs.chmodSync(file, mode);
    } finally {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    }
  }

  async put(bucket: BucketName, key: string, ciphertext: Uint8Array, meta: ObjectMeta): Promise<void> {
    const p = this.#paths(bucket, key);
    const now = this.#clock.now();
    if (!/^[0-9a-f]{64}$/.test(meta.sha256Hex)) throw new TypeError('ObjectMeta.sha256Hex must be the hex SHA-256 of the plaintext');
    const full: ObjectMeta = { ...meta };
    if (WORM_BUCKETS.has(bucket) && !full.retainUntil) full.retainUntil = (retainUntilFor(bucket, now) as Date).toISOString();
    if (LIFECYCLE_BUCKETS.has(bucket) && !full.deleteAfter) full.deleteAfter = (deleteAfterFor(bucket, now) as Date).toISOString();
    if (fs.existsSync(p.data) || fs.existsSync(p.meta)) throw new ObjectExistsError();
    this.#writeFileAtomic(p.data, ciphertext, WORM_BUCKETS.has(bucket) ? 0o444 : 0o600, true);
    const side: Sidecar = { meta: full, ciphertextSha256: sha256Hex(ciphertext), createdAt: now.toISOString() };
    this.#writeFileAtomic(p.meta, JSON.stringify(side), 0o600, false);
  }

  async get(bucket: BucketName, key: string): Promise<{ ciphertext: Uint8Array; meta: ObjectMeta }> {
    const p = this.#paths(bucket, key);
    const side = this.#readSidecar(p.meta, bucket, key);
    if (!fs.existsSync(p.data)) throw new IntegrityError(bucket);
    const bytes = fs.readFileSync(p.data);
    if (sha256Hex(bytes) !== side.ciphertextSha256) throw new IntegrityError(bucket);   // tampered file (§11.5, NN-9)
    return { ciphertext: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), meta: side.meta };
  }

  async exists(bucket: BucketName, key: string): Promise<boolean> {
    const p = this.#paths(bucket, key);
    return fs.existsSync(p.meta) || fs.existsSync(p.data);
  }

  /** Locked while retainUntil > now or under legal hold (WORM buckets); lifecycle buckets honor the legal hold too. */
  #locked(bucket: BucketName, meta: ObjectMeta, now: Date): boolean {
    if (meta.legalHold) return true;
    return WORM_BUCKETS.has(bucket) && meta.retainUntil !== undefined && Date.parse(meta.retainUntil) > now.getTime();
  }

  async delete(bucket: BucketName, key: string): Promise<void> {
    const p = this.#paths(bucket, key);
    const side = this.#readSidecar(p.meta, bucket, key);
    if (this.#locked(bucket, side.meta, this.#clock.now())) throw new ObjectLockedError();
    if (fs.existsSync(p.data)) { fs.chmodSync(p.data, 0o600); fs.unlinkSync(p.data); }
    fs.unlinkSync(p.meta);
  }

  async setLegalHold(bucket: BucketName, key: string, on: boolean): Promise<void> {
    const p = this.#paths(bucket, key);
    const side = this.#readSidecar(p.meta, bucket, key);
    const next: Sidecar = { ...side, meta: { ...side.meta, legalHold: on } };
    if (!on) delete next.meta.legalHold;
    this.#writeFileAtomic(p.meta, JSON.stringify(next), 0o600, false);
  }

  async *list(bucket: BucketName, prefix: string): AsyncIterable<string> {
    const dir = path.join(this.root, bucket, 'meta');
    if (!fs.existsSync(dir)) return;
    const keys: string[] = [];
    const walk = (d: string, rel: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(d, e.name), r);
        else if (e.name.endsWith('.json') && !e.name.endsWith('.tmp')) keys.push(r.slice(0, -'.json'.length));
      }
    };
    walk(dir, '');
    for (const k of keys.sort()) if (k.startsWith(prefix)) yield k;
  }

  /** Lifecycle sweep (cleanup.ephemeral, onboarding.kyc_purge_raw): deletes lifecycle objects whose deleteAfter has
   *  passed and that are not under legal hold. Returns the deleted keys. */
  async expire(bucket: BucketName, now: Date = this.#clock.now()): Promise<string[]> {
    if (!LIFECYCLE_BUCKETS.has(bucket)) throw new TypeError(`${bucket} has no lifecycle rule`);
    const gone: string[] = [];
    for await (const key of this.list(bucket, '')) {
      const p = this.#paths(bucket, key);
      const side = this.#readSidecar(p.meta, bucket, key);
      if (side.meta.legalHold || !side.meta.deleteAfter || Date.parse(side.meta.deleteAfter) > now.getTime()) continue;
      await this.delete(bucket, key);
      gone.push(key);
    }
    return gone;
  }
}

/** Opens the object store of a plane directory. */
export function openObjectStore(root: string, clock: Clock): LocalObjectStore {
  return new LocalObjectStore({ root, clock });
}
