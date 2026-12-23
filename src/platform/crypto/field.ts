// FieldCrypto (§5.1, §5.3, §20.2): envelope encryption of fields and objects, blind indexes and code HMACs.
// KEK (KMS) → borrower DEK (`borrower_keys`) / system DEKs (`system_keys`) → per-object DEKs.
// To decrypt, the wrapped DEK is read UNDER THE CALLER'S ROLE, so RLS decides who can decrypt (E5: crypto-enforced
// deny-by-default); shredding a borrower DEK makes every field and object of that borrower unreadable.
import { randomBytes } from 'node:crypto';
import type { BucketName, HmacKeyName, Kms, WrapContext } from '../../contracts/adapters.ts';
import { IntegrityError, KeyUnavailableError } from '../../contracts/errors.ts';
import type { Clock, FieldCrypto, FieldRef, KeyOwner, SystemKeyPurpose, Tx } from '../../contracts/platform.ts';
import type { BorrowerId, Uuid } from '../../contracts/primitives.ts';
import type { PlaneName } from '../db/db.ts';
import { isPgError, PG } from '../db/errors.ts';
import { sql } from '../db/sql.ts';
import { bytesToUuid, createUuidV7Generator, uuidToBytes } from '../ids/uuidv7.ts';
import { DecryptError, fieldAad, objectAad, openV1, parseHeader, sealV1, wrapAad } from './aead.ts';
import { sha256, sha256Hex } from './hash.ts';
import { jcs } from './jcs.ts';
import { normalizeCi, normalizeCode, normalizeCounterparty, normalizeDeviceSecret, normalizeIpPrefix, normalizePhone } from './normalize.ts';

export const SYSTEM_KEY_PURPOSES: readonly SystemKeyPurpose[] = ['otp', 'notify', 'audit', 'idem', 'archive', 'exports', 'retention', 'support', 'staging'];
export const FIELD_MAX_BYTES = 64 * 1024;
export const OBJECT_MAX_BYTES = 8 * 1024 * 1024;

const T_BYTES = 0x00;
const T_JSON = 0x01;

/** Value → [type byte][payload]: bytes are kept raw, everything else is JSON (§5.3 "JSON-serializes non-bytes"). */
function encodeValue(value: unknown): Buffer {
  if (value instanceof Uint8Array) return Buffer.concat([Buffer.from([T_BYTES]), Buffer.from(value)]);
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError('FieldCrypto.seal: value is not JSON-serializable');
  return Buffer.concat([Buffer.from([T_JSON]), Buffer.from(json, 'utf8')]);
}

function decodeValue(p: Buffer): unknown {
  if (p[0] === T_BYTES) return Buffer.from(p.subarray(1));
  if (p[0] === T_JSON) return JSON.parse(p.subarray(1).toString('utf8')) as unknown;
  throw new DecryptError('unknown plaintext type');
}

interface OwnerKey { dek: Buffer; keyRef: Buffer; version: number }
interface CacheEntry { dek: Buffer; expiresAt: number }

/** LRU of unwrapped DEKs (§5.3): TTL 60 s, max 500, zero-filled on eviction; keyed by plane + role + key + wrapped bytes. */
class DekCache {
  #m = new Map<string, CacheEntry>();
  constructor(private readonly clock: Clock, private readonly ttlMs: number, private readonly max: number) {}
  get(k: string): Buffer | null {
    const e = this.#m.get(k);
    if (!e) return null;
    if (e.expiresAt <= this.clock.now().getTime()) { this.#evict(k, e); return null; }
    this.#m.delete(k);
    this.#m.set(k, e);
    return e.dek;
  }
  set(k: string, dek: Buffer): void {
    const old = this.#m.get(k);
    if (old) this.#evict(k, old);
    this.#m.set(k, { dek, expiresAt: this.clock.now().getTime() + this.ttlMs });
    while (this.#m.size > this.max) {
      const [firstKey, first] = this.#m.entries().next().value as [string, CacheEntry];
      this.#evict(firstKey, first);
    }
  }
  dropWhere(pred: (k: string) => boolean): void {
    for (const [k, e] of [...this.#m]) if (pred(k)) this.#evict(k, e);
  }
  clear(): void { this.dropWhere(() => true); }
  get size(): number { return this.#m.size; }
  #evict(k: string, e: CacheEntry): void { e.dek.fill(0); this.#m.delete(k); }
}

export interface FieldCryptoOptions {
  /** KMS of each plane; seal/open route by tx.plane. */
  kms: (plane: PlaneName) => Kms;
  /** Plane used by bidx() and codeHmac() (no tx): the web plane (§3.3). */
  defaultPlane: PlaneName;
  clock: Clock;
  cache?: { ttlMs?: number; max?: number };
}

export interface PreparedBorrowerKey { plane: PlaneName; borrowerId: BorrowerId; version: number; wrapped: Buffer; kekVersion: number }

export interface PlatformFieldCrypto extends FieldCrypto {
  bidxFor(plane: PlaneName, kind: HmacKeyName, value: string, version?: number): Buffer;
  codeHmacFor(plane: PlaneName, purpose: string, code: string): Buffer;
  /** KMS call without a transaction (production KMS calls must stay outside transactions). */
  prepareBorrowerKey(plane: PlaneName, borrowerId: BorrowerId): Promise<PreparedBorrowerKey>;
  /** Inserts the prepared key (app_auth at signup, or app_system). */
  storeBorrowerKey(tx: Tx, key: PreparedBorrowerKey): Promise<void>;
  /**
   * Seals a field of a borrower whose key is prepared but not stored yet (signup: the borrowers row, which
   * borrower_keys references, carries ENC(b) columns). Same format and AAD as seal().
   */
  sealWithPreparedKey(tx: Tx, key: PreparedBorrowerKey, ref: FieldRef, value: unknown): Promise<Buffer>;
  /** prepare + store in one call (fine with LocalKms, which never leaves the process). */
  createBorrowerKey(tx: Tx, borrowerId: BorrowerId): Promise<{ version: number }>;
  /** Crypto-shredding (§5.1): wrapped_dek := NULL for every version (app_system). Returns rows shredded. */
  shredBorrowerKey(tx: Tx, borrowerId: BorrowerId): Promise<number>;
  /** Creates version 1 of every missing system DEK purpose (boot/setup, app_system). Returns purposes created. */
  ensureSystemKeys(tx: Tx): Promise<SystemKeyPurpose[]>;
  /** New active version of a system DEK; the old one is retired but still decrypts (§5.9). */
  rotateSystemKey(tx: Tx, purpose: SystemKeyPurpose): Promise<{ version: number }>;
  /** After a KEK rotation: rewraps every borrower/system DEK not under the latest KEK (app_system). */
  rewrapAll(tx: Tx): Promise<{ borrowerKeys: number; systemKeys: number }>;
  clearCache(): void;
}

function isBorrowerOwner(o: KeyOwner): o is { borrowerId: BorrowerId } {
  return 'borrowerId' in o;
}

const asBuf = (b: Uint8Array): Buffer => Buffer.from(b.buffer, b.byteOffset, b.byteLength);

export function createFieldCrypto(o: FieldCryptoOptions): PlatformFieldCrypto {
  const cache = new DekCache(o.clock, o.cache?.ttlMs ?? 60_000, o.cache?.max ?? 500);
  const newId = createUuidV7Generator(() => o.clock.now().getTime());

  async function unwrapCached(tx: Tx, ctx: WrapContext, wrapped: Buffer, kekVersion: number): Promise<Buffer> {
    const ck = `${tx.plane}|${tx.role}|${ctx.kind}|${ctx.ownerId}|${ctx.version}|${sha256Hex(wrapped).slice(0, 32)}`;
    const hit = cache.get(ck);
    if (hit) return hit;
    let dek: Buffer;
    try {
      dek = await o.kms(tx.plane).unwrap(wrapped, ctx, kekVersion);
    } catch {
      throw new IntegrityError('kms');                                        // e.g. another plane's KEK (NN-3)
    }
    cache.set(ck, dek);
    return dek;
  }

  /** Reads a key row under the caller's role; a role without the grant reads as "no key" (E5 → 404, never a crypto error). */
  async function readKeyRow<R>(tx: Tx, q: ReturnType<typeof sql>): Promise<R | null> {
    try {
      return await tx.maybeOne<R>(q);
    } catch (e) {
      if (isPgError(e) && e.code === PG.insufficientPrivilege) throw new KeyUnavailableError();
      throw e;
    }
  }

  async function borrowerKey(tx: Tx, borrowerId: BorrowerId, version?: number): Promise<OwnerKey> {
    const row = await readKeyRow<{ version: number; wrapped_dek: Buffer | null; kek_version: number }>(tx, version === undefined
      ? sql`SELECT version, wrapped_dek, kek_version FROM borrower_keys WHERE borrower_id = ${borrowerId} ORDER BY version DESC LIMIT 1`
      : sql`SELECT version, wrapped_dek, kek_version FROM borrower_keys WHERE borrower_id = ${borrowerId} AND version = ${version}`);
    if (!row || !row.wrapped_dek) throw new KeyUnavailableError();            // not visible to this role, or shredded
    const ctx: WrapContext = { kind: 'borrower', ownerId: borrowerId, version: row.version };
    return { dek: await unwrapCached(tx, ctx, asBuf(row.wrapped_dek), row.kek_version), keyRef: uuidToBytes(borrowerId), version: row.version };
  }

  async function systemKeyActive(tx: Tx, purpose: SystemKeyPurpose): Promise<OwnerKey> {
    const row = await readKeyRow<{ id: Uuid; version: number; wrapped_dek: Buffer | null; kek_version: number }>(tx,
      sql`SELECT id, version, wrapped_dek, kek_version FROM system_keys WHERE purpose = ${purpose} AND status = 'active' ORDER BY version DESC LIMIT 1`);
    if (!row || !row.wrapped_dek) throw new KeyUnavailableError();
    const ctx: WrapContext = { kind: 'system', ownerId: purpose, version: row.version };
    return { dek: await unwrapCached(tx, ctx, asBuf(row.wrapped_dek), row.kek_version), keyRef: uuidToBytes(row.id), version: row.version };
  }

  async function systemKeyById(tx: Tx, purpose: SystemKeyPurpose, keyRef: Buffer, headerVersion: number): Promise<OwnerKey> {
    const id = bytesToUuid(keyRef);
    const row = await readKeyRow<{ purpose: string; version: number; wrapped_dek: Buffer | null; kek_version: number }>(tx,
      sql`SELECT purpose, version, wrapped_dek, kek_version FROM system_keys WHERE id = ${id}`);
    if (!row || !row.wrapped_dek) throw new KeyUnavailableError();
    if (row.purpose !== purpose || row.version !== headerVersion) throw new IntegrityError(`system:${purpose}`);
    const ctx: WrapContext = { kind: 'system', ownerId: purpose, version: row.version };
    return { dek: await unwrapCached(tx, ctx, asBuf(row.wrapped_dek), row.kek_version), keyRef, version: row.version };
  }

  const keyForSeal = (tx: Tx, owner: KeyOwner): Promise<OwnerKey> =>
    isBorrowerOwner(owner) ? borrowerKey(tx, owner.borrowerId) : systemKeyActive(tx, owner.system);

  async function keyForOpen(tx: Tx, owner: KeyOwner, keyRef: Buffer, version: number, what: string): Promise<OwnerKey> {
    if (isBorrowerOwner(owner)) {
      if (!keyRef.equals(uuidToBytes(owner.borrowerId))) throw new IntegrityError(what);
      return borrowerKey(tx, owner.borrowerId, version);
    }
    return systemKeyById(tx, owner.system, keyRef, version);
  }

  function bidxFor(plane: PlaneName, kind: HmacKeyName, value: string, version?: number): Buffer {
    const kms = o.kms(plane);
    const opt = version === undefined ? {} : { version };
    const utf8 = (s: string): Buffer => Buffer.from(s, 'utf8');
    switch (kind) {
      case 'ci': return kms.hmac('ci', utf8(normalizeCi(value)), opt);
      case 'phone': return kms.hmac('phone', utf8(normalizePhone(value)), opt);
      case 'device': return kms.hmac('device', normalizeDeviceSecret(value), opt);
      case 'counterparty': return kms.hmac('counterparty', utf8(normalizeCounterparty(value)), opt);
      case 'ip': return kms.hmac('ip', utf8(normalizeIpPrefix(value)), { ...opt, day: o.clock.today() });
      case 'codes': return kms.hmac('codes', utf8(normalizeCode(value)), opt);
      case 'session': return kms.hmac('session', utf8(value), opt);
    }
  }

  function codeHmacFor(plane: PlaneName, purpose: string, code: string): Buffer {
    return o.kms(plane).hmac('codes', Buffer.from(`${purpose}:${normalizeCode(code)}`, 'utf8'));
  }

  async function insertSystemKey(tx: Tx, purpose: SystemKeyPurpose, version: number): Promise<void> {
    const { plaintext, wrapped, kekVersion } = await o.kms(tx.plane).generateDataKey(purpose, { kind: 'system', ownerId: purpose, version });
    plaintext.fill(0);
    await tx.execute(sql`INSERT INTO system_keys (id, purpose, version, wrapped_dek, kek_version, status, created_at)
      VALUES (${newId()}, ${purpose}, ${version}, ${wrapped}, ${kekVersion}, 'active', ${o.clock.now()})`);
  }

  async function prepareBorrowerKey(plane: PlaneName, borrowerId: BorrowerId): Promise<PreparedBorrowerKey> {
    const { plaintext, wrapped, kekVersion } = await o.kms(plane).generateDataKey('borrower', { kind: 'borrower', ownerId: borrowerId, version: 1 });
    plaintext.fill(0);
    return { plane, borrowerId, version: 1, wrapped, kekVersion };
  }

  async function storeBorrowerKey(tx: Tx, k: PreparedBorrowerKey): Promise<void> {
    if (k.plane !== tx.plane) throw new IntegrityError('borrower_keys');
    await tx.execute(sql`INSERT INTO borrower_keys (borrower_id, version, wrapped_dek, kek_version, created_at)
      VALUES (${k.borrowerId}, ${k.version}, ${k.wrapped}, ${k.kekVersion}, ${o.clock.now()})`);
  }

  return {
    async seal(tx, ref: FieldRef, value) {
      const plain = encodeValue(value);
      if (plain.length - 1 > FIELD_MAX_BYTES) throw new RangeError(`field ${ref.table}.${ref.column} exceeds 64 KiB`);
      const k = await keyForSeal(tx, ref.owner);
      return sealV1(k.dek, k.keyRef, k.version, plain, fieldAad(tx.plane, ref.table, ref.column, ref.rowId));
    },

    async open<T = unknown>(tx: Tx, ref: FieldRef, ciphertext: Buffer): Promise<T> {
      const what = `${ref.table}.${ref.column}`;
      let h;
      try { h = parseHeader(ciphertext); } catch { throw new IntegrityError(what); }
      const k = await keyForOpen(tx, ref.owner, h.keyRef, h.keyVersion, what);
      try {
        return decodeValue(openV1(k.dek, ciphertext, fieldAad(tx.plane, ref.table, ref.column, ref.rowId))) as T;
      } catch {
        throw new IntegrityError(what);
      }
    },

    async sealObject(tx, { bucket, key, owner, plaintext }) {
      if (plaintext.length > OBJECT_MAX_BYTES) throw new RangeError(`object ${bucket}/${key} exceeds 8 MiB`);
      const hash = sha256Hex(plaintext);
      const objDek = randomBytes(32);
      try {
        const ciphertext = sealV1(objDek, sha256(`${bucket}/${key}`).subarray(0, 16), 1, plaintext, objectAad(tx.plane, bucket, key, hash));
        const k = await keyForSeal(tx, owner);
        const dekWrapped = sealV1(k.dek, k.keyRef, k.version, objDek, wrapAad(tx.plane, 'object', `${bucket}/${key}`, 1));
        return { ciphertext, sha256Hex: hash, dekWrapped };
      } finally {
        objDek.fill(0);
      }
    },

    async openObject(tx, { bucket, key, owner, ciphertext, sha256Hex: expected, dekWrapped }) {
      let h;
      try { h = parseHeader(dekWrapped); } catch { throw new IntegrityError(bucket); }
      const k = await keyForOpen(tx, owner, h.keyRef, h.keyVersion, bucket);
      let objDek: Buffer;
      try { objDek = openV1(k.dek, dekWrapped, wrapAad(tx.plane, 'object', `${bucket}/${key}`, 1)); } catch { throw new IntegrityError(bucket); }
      try {
        const plain = openV1(objDek, ciphertext, objectAad(tx.plane, bucket, key, expected));
        if (sha256Hex(plain) !== expected) throw new IntegrityError(bucket);
        return new Uint8Array(plain.buffer, plain.byteOffset, plain.byteLength);
      } catch (e) {
        if (e instanceof IntegrityError) throw e;
        throw new IntegrityError(bucket);
      } finally {
        objDek.fill(0);
      }
    },

    async sealWithPreparedKey(tx, key, ref, value) {
      if (key.plane !== tx.plane) throw new IntegrityError('borrower_keys');
      if (!('borrowerId' in ref.owner) || ref.owner.borrowerId !== key.borrowerId) throw new IntegrityError(`${ref.table}.${ref.column}`);
      const plain = encodeValue(value);
      if (plain.length - 1 > FIELD_MAX_BYTES) throw new RangeError(`field ${ref.table}.${ref.column} exceeds 64 KiB`);
      const dek = await unwrapCached(tx, { kind: 'borrower', ownerId: key.borrowerId, version: key.version }, key.wrapped, key.kekVersion);
      return sealV1(dek, uuidToBytes(key.borrowerId), key.version, plain, fieldAad(tx.plane, ref.table, ref.column, ref.rowId));
    },

    bidx: (kind, value, version) => bidxFor(o.defaultPlane, kind, value, version),
    codeHmac: (purpose, code) => codeHmacFor(o.defaultPlane, purpose, code),
    jcs: (value) => jcs(value),
    sha256: (data) => sha256(data),
    bidxFor,
    codeHmacFor,

    prepareBorrowerKey,
    storeBorrowerKey,

    async createBorrowerKey(tx, borrowerId) {
      const k = await prepareBorrowerKey(tx.plane, borrowerId);
      await storeBorrowerKey(tx, k);
      return { version: k.version };
    },

    async shredBorrowerKey(tx, borrowerId) {
      const r = await tx.execute(sql`UPDATE borrower_keys SET wrapped_dek = NULL, destroyed_at = ${o.clock.now()}
        WHERE borrower_id = ${borrowerId} AND wrapped_dek IS NOT NULL`);
      cache.dropWhere((k) => k.includes(`|borrower|${borrowerId}|`));
      return r.rowCount;
    },

    async ensureSystemKeys(tx) {
      const rows = await tx.query<{ purpose: SystemKeyPurpose }>(sql`SELECT DISTINCT purpose FROM system_keys WHERE status = 'active'`);
      const have = new Set(rows.map((r) => r.purpose));
      const created: SystemKeyPurpose[] = [];
      for (const p of SYSTEM_KEY_PURPOSES) {
        if (have.has(p)) continue;
        const max = await tx.one<{ v: number | null }>(sql`SELECT max(version) AS v FROM system_keys WHERE purpose = ${p}`);
        await insertSystemKey(tx, p, (max.v ?? 0) + 1);
        created.push(p);
      }
      return created;
    },

    async rotateSystemKey(tx, purpose) {
      const max = await tx.one<{ v: number | null }>(sql`SELECT max(version) AS v FROM system_keys WHERE purpose = ${purpose}`);
      const version = (max.v ?? 0) + 1;
      await tx.execute(sql`UPDATE system_keys SET status = 'retired', retired_at = ${o.clock.now()} WHERE purpose = ${purpose} AND status = 'active'`);
      await insertSystemKey(tx, purpose, version);
      return { version };
    },

    async rewrapAll(tx) {
      const kms = o.kms(tx.plane);
      const latest = Math.max(0, ...kms.keyAges().filter((a) => a.name.endsWith('/kek')).map((a) => a.version));
      let borrowerKeys = 0;
      let systemKeys = 0;
      const bks = await tx.query<{ borrower_id: string; version: number; wrapped_dek: Buffer; kek_version: number }>(
        sql`SELECT borrower_id, version, wrapped_dek, kek_version FROM borrower_keys WHERE wrapped_dek IS NOT NULL AND kek_version < ${latest}`);
      for (const r of bks) {
        const re = await kms.rewrap(asBuf(r.wrapped_dek), { kind: 'borrower', ownerId: r.borrower_id, version: r.version }, r.kek_version);
        await tx.execute(sql`UPDATE borrower_keys SET wrapped_dek = ${re.wrapped}, kek_version = ${re.kekVersion}
          WHERE borrower_id = ${r.borrower_id} AND version = ${r.version}`);
        borrowerKeys++;
      }
      const sks = await tx.query<{ id: string; purpose: string; version: number; wrapped_dek: Buffer; kek_version: number }>(
        sql`SELECT id, purpose, version, wrapped_dek, kek_version FROM system_keys WHERE wrapped_dek IS NOT NULL AND kek_version < ${latest}`);
      for (const r of sks) {
        const re = await kms.rewrap(asBuf(r.wrapped_dek), { kind: 'system', ownerId: r.purpose, version: r.version }, r.kek_version);
        await tx.execute(sql`UPDATE system_keys SET wrapped_dek = ${re.wrapped}, kek_version = ${re.kekVersion} WHERE id = ${r.id}`);
        systemKeys++;
      }
      cache.clear();
      return { borrowerKeys, systemKeys };
    },

    clearCache: () => cache.clear(),
  };
}
