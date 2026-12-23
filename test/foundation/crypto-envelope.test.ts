import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Kms } from '../../src/contracts/adapters.ts';
import { IntegrityError, KeyUnavailableError } from '../../src/contracts/errors.ts';
import type { Claims } from '../../src/contracts/platform.ts';
import { PERSONAS } from '../../src/contracts/personas.ts';
import type { BorrowerId } from '../../src/contracts/primitives.ts';
import { CT_HEADER_LEN, SYSTEM_KEY_PURPOSES, createFieldCrypto, parseHeader, type PlatformFieldCrypto } from '../../src/platform/crypto/index.ts';
import { uuidToBytes } from '../../src/platform/ids/uuidv7.ts';
import { LocalKms } from '../../src/platform/kms/index.ts';
import type { PlatformDb } from '../../src/platform/db/index.ts';
import { FakeClock, adminExec, adminSql, openTestDb } from '../harness/index.ts';

const juana = PERSONAS.borrowers.juana.id as BorrowerId;
const rosa = PERSONAS.borrowers.rosa.id as BorrowerId;
const bancoa = PERSONAS.orgs.bancoa.id;

// Test stand-in for the A2 schema (§4.4.0 key tables, §4.6 grants: borrower_keys S own / S lend* / S,U sys; system_keys S all).
const KEY_TABLES = `
CREATE TABLE borrower_keys (borrower_id uuid, version int, wrapped_dek bytea NULL, kek_version int, created_at timestamptz,
  destroyed_at timestamptz, PRIMARY KEY (borrower_id, version), CHECK ((wrapped_dek IS NULL) = (destroyed_at IS NOT NULL)));
CREATE TABLE system_keys (id uuid PRIMARY KEY, purpose text CHECK (purpose IN ('otp','notify','audit','idem','archive','exports','retention','support','staging')),
  version int, wrapped_dek bytea, kek_version int, status text CHECK (status IN ('active','retired')), created_at timestamptz, retired_at timestamptz,
  UNIQUE (purpose, version));
CREATE TABLE test_consents (borrower_id uuid, lender_id uuid, active boolean);
ALTER TABLE borrower_keys ENABLE ROW LEVEL SECURITY; ALTER TABLE borrower_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE system_keys ENABLE ROW LEVEL SECURITY; ALTER TABLE system_keys FORCE ROW LEVEL SECURITY;
CREATE POLICY bk_auth ON borrower_keys TO app_auth USING (true) WITH CHECK (true);
CREATE POLICY bk_own ON borrower_keys FOR SELECT TO app_borrower USING (borrower_id = nullif(current_setting('app.borrower_id', true), '')::uuid);
CREATE POLICY bk_lend ON borrower_keys FOR SELECT TO app_lender USING (EXISTS (SELECT 1 FROM test_consents c
  WHERE c.borrower_id = borrower_keys.borrower_id AND c.lender_id = nullif(current_setting('app.lender_id', true), '')::uuid AND c.active));
CREATE POLICY bk_sys ON borrower_keys TO app_system USING (true) WITH CHECK (true);
CREATE POLICY sk_read ON system_keys FOR SELECT TO app_auth, app_borrower, app_lender, app_staff, app_public USING (true);
CREATE POLICY sk_sys ON system_keys TO app_system USING (true) WITH CHECK (true);
GRANT SELECT, INSERT ON borrower_keys TO app_auth;
GRANT SELECT ON borrower_keys TO app_borrower, app_lender;
GRANT SELECT, UPDATE ON borrower_keys TO app_system;
GRANT SELECT ON test_consents TO app_lender;
GRANT SELECT ON system_keys TO app_auth, app_borrower, app_lender, app_staff, app_public;
GRANT SELECT, INSERT, UPDATE ON system_keys TO app_system;`;

const claims = {
  auth: { request_id: 'req_a' } satisfies Claims,
  sys: { request_id: 'req_s', job: 'test' } satisfies Claims,
  borrower: (b: string): Claims => ({ request_id: 'req_b', borrower_id: b, session_id: b, device_id: b, actor_type: 'borrower' }),
  lender: { request_id: 'req_l', lender_id: bancoa, actor_type: 'api_client', actor_id: 'bancoa-pilot' } satisfies Claims,
  staff: { request_id: 'req_st', staff_id: PERSONAS.orgUsers.sofia.id, staff_roles: 'support_agent' } satisfies Claims,
};

/** Counts KMS unwraps (the DEK cache must avoid them). */
function counting(kms: Kms): Kms & { unwraps: number } {
  const c: Kms & { unwraps: number } = {
    unwraps: 0,
    plane: kms.plane,
    generateDataKey: (p, ctx) => kms.generateDataKey(p, ctx),
    unwrap: async (w, ctx, v) => { c.unwraps++; return kms.unwrap(w, ctx, v); },
    rewrap: (w, ctx, v) => kms.rewrap(w, ctx, v),
    hmac: (k, d, o) => kms.hmac(k, d, o),
    sign: (k, d) => kms.sign(k, d),
    verify: (id, d, sig) => kms.verify(id, d, sig),
    publicJwks: () => kms.publicJwks(),
    pinPepper: (v) => kms.pinPepper(v),
    keyAges: () => kms.keyAges(),
  };
  return c;
}

let clock: FakeClock;
let db: PlatformDb;
let kmsB: LocalKms;
let kms: Kms & { unwraps: number };
let fc: PlatformFieldCrypto;
const ref = (b: string, column = 'full_name_enc', rowId = b) => ({ table: 'borrower_identity', column, rowId, owner: { borrowerId: b as BorrowerId } });

beforeAll(async () => {
  clock = new FakeClock();
  db = await openTestDb({ clock });
  await adminExec(db, KEY_TABLES);
  kmsB = LocalKms.fromSeed({ plane: 'BO-B', seed: 'envelope-test' });
  kms = counting(kmsB);
  fc = createFieldCrypto({ kms: () => kms, defaultPlane: 'BO-B', clock });
  await db.withRole('app_auth', claims.auth, async (tx) => { await fc.createBorrowerKey(tx, juana); await fc.createBorrowerKey(tx, rosa); });
  expect(await db.withRole('app_system', claims.sys, (tx) => fc.ensureSystemKeys(tx))).toEqual(SYSTEM_KEY_PURPOSES);
});
afterAll(async () => { await db.close(); kmsB.destroy(); });

describe('envelope encryption (§5.1, §5.3)', () => {
  it('borrower fields: seal/open round trip; key ref = borrower id; JSON and bytes', async () => {
    const ct = await db.withRole('app_borrower', claims.borrower(juana), (tx) => fc.seal(tx, ref(juana), { name: 'Juana Mamani Quispe', n: 1 }));
    const h = parseHeader(ct);
    expect(h.keyRef.equals(uuidToBytes(juana))).toBe(true);
    expect(h.keyVersion).toBe(1);
    expect(ct.subarray(CT_HEADER_LEN).includes(Buffer.from('Juana'))).toBe(false);
    expect(await db.withRole('app_borrower', claims.borrower(juana), (tx) => fc.open(tx, ref(juana), ct))).toEqual({ name: 'Juana Mamani Quispe', n: 1 });
    const bytes = await db.withRole('app_system', claims.sys, (tx) => fc.seal(tx, ref(juana, 'photo_enc'), Buffer.from([0, 1, 2])));
    const back = await db.withRole('app_system', claims.sys, (tx) => fc.open<Buffer>(tx, ref(juana, 'photo_enc'), bytes));
    expect(Buffer.isBuffer(back) && back.equals(Buffer.from([0, 1, 2]))).toBe(true);
    await expect(db.withRole('app_system', claims.sys, (tx) => fc.seal(tx, ref(juana), 'x'.repeat(70_000)))).rejects.toThrow(/64 KiB/);
  });

  it('a ciphertext moved to another row, column or owner fails (AAD row binding)', async () => {
    const ct = await db.withRole('app_system', claims.sys, (tx) => fc.seal(tx, ref(juana), 'Juana'));
    await expect(db.withRole('app_system', claims.sys, (tx) => fc.open(tx, ref(juana, 'full_name_enc', rosa), ct))).rejects.toThrow(IntegrityError);
    await expect(db.withRole('app_system', claims.sys, (tx) => fc.open(tx, ref(juana, 'ci_enc'), ct))).rejects.toThrow(IntegrityError);
    await expect(db.withRole('app_system', claims.sys, (tx) => fc.open(tx, ref(rosa, 'full_name_enc', juana), ct))).rejects.toThrow(IntegrityError);
    const tampered = Buffer.from(ct); tampered[tampered.length - 1] = (tampered[tampered.length - 1] as number) ^ 1;
    await expect(db.withRole('app_system', claims.sys, (tx) => fc.open(tx, ref(juana), tampered))).rejects.toThrow(IntegrityError);
  });

  it('crypto-enforced deny-by-default (E5): the DEK is read under the caller role; RLS decides', async () => {
    const ct = await db.withRole('app_system', claims.sys, (tx) => fc.seal(tx, ref(juana), 'Juana'));
    await expect(db.withRole('app_borrower', claims.borrower(rosa), (tx) => fc.open(tx, ref(juana), ct))).rejects.toThrow(KeyUnavailableError);
    await expect(db.withRole('app_lender', claims.lender, (tx) => fc.open(tx, ref(juana), ct))).rejects.toThrow(KeyUnavailableError);
    await adminSql(db, 'INSERT INTO test_consents VALUES ($1, $2, true)', [juana, bancoa]);
    expect(await db.withRole('app_lender', claims.lender, (tx) => fc.open(tx, ref(juana), ct))).toBe('Juana');
    await adminSql(db, 'UPDATE test_consents SET active = false');             // revoked: the cached DEK must not help
    await expect(db.withRole('app_lender', claims.lender, (tx) => fc.open(tx, ref(juana), ct))).rejects.toThrow(KeyUnavailableError);
    await expect(db.withRole('app_staff', claims.staff, (tx) => fc.open(tx, ref(juana), ct))).rejects.toThrow(KeyUnavailableError);   // no grant at all
  });

  it('the DEK cache (TTL 60 s) is keyed by plane and role and avoids repeated KMS unwraps', async () => {
    fc.clearCache();
    const ct = await db.withRole('app_system', claims.sys, (tx) => fc.seal(tx, ref(rosa), 'Rosa'));
    const before = kms.unwraps;
    for (let i = 0; i < 3; i++) await db.withRole('app_system', claims.sys, (tx) => fc.open(tx, ref(rosa), ct));
    expect(kms.unwraps - before).toBe(0);                                     // cached since the seal
    await db.withRole('app_borrower', claims.borrower(rosa), (tx) => fc.open(tx, ref(rosa), ct));
    expect(kms.unwraps - before).toBe(1);                                     // another role: own entry
    clock.advance('61s');
    await db.withRole('app_system', claims.sys, (tx) => fc.open(tx, ref(rosa), ct));
    expect(kms.unwraps - before).toBe(2);                                     // expired
  });

  it('system DEKs: key ref = system_keys.id, purpose checked, rotation keeps old ciphertexts readable', async () => {
    const otpRef = { table: 'otp_challenges', column: 'code_enc', rowId: 'c1', owner: { system: 'otp' as const } };
    const ct = await db.withRole('app_auth', claims.auth, (tx) => fc.seal(tx, otpRef, '123456'));
    const ids = await adminSql<{ id: string }>(db, `SELECT id FROM system_keys WHERE purpose = 'otp'`);
    expect(parseHeader(ct).keyRef.equals(uuidToBytes(ids[0]?.id as string))).toBe(true);
    expect(await db.withRole('app_auth', claims.auth, (tx) => fc.open(tx, otpRef, ct))).toBe('123456');
    await expect(db.withRole('app_auth', claims.auth, (tx) => fc.open(tx, { ...otpRef, owner: { system: 'audit' } }, ct))).rejects.toThrow(IntegrityError);
    expect(await db.withRole('app_system', claims.sys, (tx) => fc.rotateSystemKey(tx, 'otp'))).toEqual({ version: 2 });
    const ct2 = await db.withRole('app_auth', claims.auth, (tx) => fc.seal(tx, otpRef, '654321'));
    expect(parseHeader(ct2).keyVersion).toBe(2);
    expect(await db.withRole('app_auth', claims.auth, (tx) => fc.open(tx, otpRef, ct))).toBe('123456');
    expect(await db.withRole('app_auth', claims.auth, (tx) => fc.open(tx, otpRef, ct2))).toBe('654321');
  });

  it('objects: per-object DEK wrapped by the owner key; tampering, wrong hash or another object fail', async () => {
    const plaintext = Buffer.from('%PDF-1.4 extracto sintético');
    const o = await db.withRole('app_borrower', claims.borrower(juana), (tx) =>
      fc.sealObject(tx, { bucket: 'documents', key: `${juana}/doc-1`, owner: { borrowerId: juana }, plaintext }));
    expect(o.sha256Hex).toMatch(/^[0-9a-f]{64}$/);
    expect(parseHeader(o.dekWrapped).keyRef.equals(uuidToBytes(juana))).toBe(true);
    const open = (patch: Partial<{ key: string; ciphertext: Uint8Array; sha256Hex: string; dekWrapped: Buffer }> = {}) =>
      db.withRole('app_borrower', claims.borrower(juana), (tx) => fc.openObject(tx, {
        bucket: 'documents', key: `${juana}/doc-1`, owner: { borrowerId: juana }, ciphertext: o.ciphertext, sha256Hex: o.sha256Hex, dekWrapped: o.dekWrapped, ...patch,
      }));
    expect(Buffer.from(await open()).equals(plaintext)).toBe(true);
    const bad = Buffer.from(o.ciphertext); bad[40] = (bad[40] as number) ^ 1;
    await expect(open({ ciphertext: bad })).rejects.toThrow(IntegrityError);
    await expect(open({ sha256Hex: 'f'.repeat(64) })).rejects.toThrow(IntegrityError);
    await expect(open({ key: `${juana}/doc-2` })).rejects.toThrow(IntegrityError);
    const archive = await db.withRole('app_system', claims.sys, (tx) =>
      fc.sealObject(tx, { bucket: 'audit-archive', key: 'bo-b/audit/2026-10-12.jsonl', owner: { system: 'archive' }, plaintext: Buffer.from('{}\n') }));
    const back = await db.withRole('app_system', claims.sys, (tx) => fc.openObject(tx, {
      bucket: 'audit-archive', key: 'bo-b/audit/2026-10-12.jsonl', owner: { system: 'archive' }, ...archive }));
    expect(Buffer.from(back).toString()).toBe('{}\n');
  });

  it('crypto-shredding: destroying the borrower DEK makes every field and object of that borrower unreadable', async () => {
    const field = await db.withRole('app_borrower', claims.borrower(rosa), (tx) => fc.seal(tx, ref(rosa), 'Rosa Condori Lima'));
    const obj = await db.withRole('app_borrower', claims.borrower(rosa), (tx) =>
      fc.sealObject(tx, { bucket: 'documents', key: `${rosa}/doc`, owner: { borrowerId: rosa }, plaintext: Buffer.from('worm bytes') }));
    expect(await db.withRole('app_system', claims.sys, (tx) => fc.shredBorrowerKey(tx, rosa))).toBe(1);
    const row = await adminSql<{ wrapped_dek: Buffer | null; destroyed_at: Date | null }>(db, 'SELECT wrapped_dek, destroyed_at FROM borrower_keys WHERE borrower_id = $1', [rosa]);
    expect(row[0]?.wrapped_dek).toBeNull();
    expect(row[0]?.destroyed_at).toBeInstanceOf(Date);
    for (const c of [claims.borrower(rosa), claims.sys]) {
      await expect(db.withRole(c.job ? 'app_system' : 'app_borrower', c, (tx) => fc.open(tx, ref(rosa), field))).rejects.toThrow(KeyUnavailableError);
      await expect(db.withRole(c.job ? 'app_system' : 'app_borrower', c, (tx) => fc.openObject(tx, {
        bucket: 'documents', key: `${rosa}/doc`, owner: { borrowerId: rosa }, ...obj }))).rejects.toThrow(KeyUnavailableError);
    }
    expect(await db.withRole('app_system', claims.sys, (tx) => fc.shredBorrowerKey(tx, rosa))).toBe(0);   // idempotent
  });

  it('another plane cannot decrypt: different KEK and the plane in the AAD', async () => {
    const ct = await db.withRole('app_system', claims.sys, (tx) => fc.seal(tx, ref(juana), 'Juana'));
    const boA = LocalKms.fromSeed({ plane: 'BO-A', seed: 'envelope-test' });
    const fcA = createFieldCrypto({ kms: () => boA, defaultPlane: 'BO-A', clock });
    await expect(db.withRole('app_system', claims.sys, (tx) => fcA.open(tx, ref(juana), ct))).rejects.toThrow(IntegrityError);
    expect(fcA.bidx('ci', '9990012 LP').equals(fc.bidx('ci', '9990012'))).toBe(false);
    boA.destroy();
  });

  it('KEK rotation: rewrapAll moves every DEK to the new KEK without re-encrypting data', async () => {
    const ct = await db.withRole('app_system', claims.sys, (tx) => fc.seal(tx, ref(juana), 'Juana'));
    const r = await db.withRole('app_system', claims.sys, (tx) => fc.rewrapAll(tx));
    expect(r).toEqual({ borrowerKeys: 0, systemKeys: 0 });                    // single KEK: nothing to do
    expect(await db.withRole('app_system', claims.sys, (tx) => fc.open(tx, ref(juana), ct))).toBe('Juana');
  });
});

describe('blind indexes and code HMACs (§5.4, §5.7)', () => {
  it('normalize before HMAC; IP indexes use the La Paz day key', () => {
    expect(fc.bidx('ci', '1234567-1B LP').equals(fc.bidx('ci', '12345671b'))).toBe(true);
    expect(fc.bidx('phone', '+591 7000 0001').equals(fc.bidx('phone', '70000001'))).toBe(true);
    expect(fc.bidx('ci', '1234567')).toHaveLength(32);
    const before = fc.bidx('ip', '203.0.113.7');
    expect(fc.bidx('ip', '203.0.113.200').equals(before)).toBe(true);        // same /24, same day
    clock.advance('24h');
    expect(fc.bidx('ip', '203.0.113.7').equals(before)).toBe(false);         // unlinkable across days
    expect(fc.codeHmac('share:loan_evaluation', 'k7m2-9qxd').equals(fc.codeHmac('share:loan_evaluation', 'K7M29QXD'))).toBe(true);
    expect(fc.codeHmac('share:loan_evaluation', 'K7M29QXD').equals(fc.codeHmac('share:certificate_verify', 'K7M29QXD'))).toBe(false);
    expect(fc.codeHmac('otp:c1', '123456').equals(kmsB.hmac('codes', Buffer.from('otp:c1:123456')))).toBe(true);
    expect(fc.jcs({ b: 1, a: 2 }).toString()).toBe('{"a":2,"b":1}');
    expect(fc.sha256(Buffer.from('')).toString('hex')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});

describe('KEK rotation end to end', () => {
  it('rewraps borrower and system DEKs after a new KEK version appears', async () => {
    const c = new FakeClock();
    const d = await openTestDb({ clock: c });
    await adminExec(d, KEY_TABLES);
    const { makeTempVault } = await import('../harness/vault.ts');
    const v = makeTempVault(['BO-B']);
    let k = LocalKms.open({ vaultRoot: v.root, plane: 'BO-B' });
    let f = createFieldCrypto({ kms: () => k, defaultPlane: 'BO-B', clock: c });
    await d.withRole('app_auth', claims.auth, (tx) => f.createBorrowerKey(tx, juana));
    await d.withRole('app_system', claims.sys, (tx) => f.ensureSystemKeys(tx));
    const ct = await d.withRole('app_system', claims.sys, (tx) => f.seal(tx, ref(juana), 'Juana'));
    k.destroy();
    const fs = await import('node:fs');
    fs.writeFileSync(`${v.root}/bo-b/kek.v2.key`, Buffer.alloc(32, 3), { mode: 0o600 });
    k = LocalKms.open({ vaultRoot: v.root, plane: 'BO-B' });
    f = createFieldCrypto({ kms: () => k, defaultPlane: 'BO-B', clock: c });
    expect(await d.withRole('app_system', claims.sys, (tx) => f.rewrapAll(tx))).toEqual({ borrowerKeys: 1, systemKeys: 9 });
    expect(await adminSql(d, 'SELECT DISTINCT kek_version FROM borrower_keys UNION SELECT DISTINCT kek_version FROM system_keys')).toEqual([{ kek_version: 2 }]);
    expect(await d.withRole('app_system', claims.sys, (tx) => f.open(tx, ref(juana), ct))).toBe('Juana');
    k.destroy();
    v.cleanup();
    await d.close();
  });
});
