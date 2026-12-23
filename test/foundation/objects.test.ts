// LocalObjectStore (§3.4, §4.5, NN-9): WORM buckets refuse overwrite and early delete (retain-until, legal hold),
// files are 0444, every read re-checks the SHA-256, lifecycle buckets expire (KYC images after 90 d), and objects
// sealed by FieldCrypto round-trip through the store.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IntegrityError, ObjectExistsError, ObjectLockedError } from '../../src/contracts/errors.ts';
import { sha256Hex } from '../../src/platform/crypto/hash.ts';
import { LocalObjectStore, ObjectKeyError, ObjectNotFoundError } from '../../src/platform/objects/index.ts';
import { FakeClock, claims, openTestPlane, type TestPlane } from '../harness/index.ts';

let dir: string;
let clock: FakeClock;
let store: LocalObjectStore;
const meta = (bytes: string) => ({ sha256Hex: sha256Hex(bytes), contentType: 'application/octet-stream' });

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-obj-'));
  clock = new FakeClock();
  store = new LocalObjectStore({ root: dir, clock });
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('write-once buckets', () => {
  it('refuse a second put on the same key', async () => {
    await store.put('documents', 'b1/doc1', Buffer.from('v1'), meta('v1'));
    await expect(store.put('documents', 'b1/doc1', Buffer.from('v2'), meta('v2'))).rejects.toBeInstanceOf(ObjectExistsError);
    expect(Buffer.from((await store.get('documents', 'b1/doc1')).ciphertext).toString()).toBe('v1');
  });

  it('set retain-until (upload + 10 y) and refuse delete before it, then allow it after', async () => {
    await store.put('audit-archive', 'BO-B/audit/2026-10-11.jsonl', Buffer.from('seg'), meta('seg'));
    const { meta: m } = await store.get('audit-archive', 'BO-B/audit/2026-10-11.jsonl');
    expect(m.retainUntil).toBe('2036-10-12T14:00:00.000Z');
    await expect(store.delete('audit-archive', 'BO-B/audit/2026-10-11.jsonl')).rejects.toBeInstanceOf(ObjectLockedError);
    clock.set('2036-10-12T14:00:00.001Z');
    await store.delete('audit-archive', 'BO-B/audit/2026-10-11.jsonl');
    expect(await store.exists('audit-archive', 'BO-B/audit/2026-10-11.jsonl')).toBe(false);
    clock.set('2026-10-12T14:00:00.000Z');
  });

  it('a legal hold blocks delete even after retain-until', async () => {
    await store.put('certificates', 'c/1', Buffer.from('pdf'), { ...meta('pdf'), retainUntil: '2026-10-12T15:00:00.000Z' });
    await store.setLegalHold('certificates', 'c/1', true);
    clock.advance('2h');
    await expect(store.delete('certificates', 'c/1')).rejects.toBeInstanceOf(ObjectLockedError);
    await store.setLegalHold('certificates', 'c/1', false);
    await store.delete('certificates', 'c/1');
    clock.set('2026-10-12T14:00:00.000Z');
  });

  it('store data files read-only (0444) and detect a tampered file on read', async () => {
    await store.put('repayment-files', 'lender/abc', Buffer.from('csv'), meta('csv'));
    const file = path.join(dir, 'repayment-files', 'data', 'lender', 'abc');
    expect(fs.statSync(file).mode & 0o777).toBe(0o444);
    fs.chmodSync(file, 0o600);
    fs.writeFileSync(file, 'CSV');                                   // what an attacker with disk access would do
    await expect(store.get('repayment-files', 'lender/abc')).rejects.toBeInstanceOf(IntegrityError);
  });
});

describe('lifecycle buckets', () => {
  it('expire KYC images after 90 days unless under legal hold', async () => {
    await store.put('kyc-raw', 'chk1/selfie', Buffer.from('img'), meta('img'));
    await store.put('kyc-raw', 'chk2/selfie', Buffer.from('img'), meta('img'));
    await store.setLegalHold('kyc-raw', 'chk2/selfie', true);
    expect(await store.expire('kyc-raw')).toEqual([]);
    clock.advance('90d');
    clock.advance('1s');
    expect(await store.expire('kyc-raw')).toEqual(['chk1/selfie']);
    expect(await store.exists('kyc-raw', 'chk1/selfie')).toBe(false);
    expect(await store.exists('kyc-raw', 'chk2/selfie')).toBe(true);
    clock.set('2026-10-12T14:00:00.000Z');
  });

  it('mutable buckets allow delete at any time; lists are sorted by key', async () => {
    await store.put('display', 'd/2', Buffer.from('x'), meta('x'));
    await store.put('display', 'd/1', Buffer.from('x'), meta('x'));
    const keys: string[] = [];
    for await (const k of store.list('display', 'd/')) keys.push(k);
    expect(keys).toEqual(['d/1', 'd/2']);
    await store.delete('display', 'd/1');
    await expect(store.get('display', 'd/1')).rejects.toBeInstanceOf(ObjectNotFoundError);
  });

  it('rejects path traversal and malformed keys', async () => {
    for (const k of ['../x', 'a/../b', '/abs', 'a//b', '', 'a/.']) {
      await expect(store.put('display', k, Buffer.from('x'), meta('x'))).rejects.toBeInstanceOf(ObjectKeyError);
    }
  });
});

describe('sealed objects through the store', () => {
  let t: TestPlane;
  beforeAll(async () => { t = await openTestPlane(); });
  afterAll(() => t.close());

  it('round-trip under a system DEK; the plaintext hash and the per-object DEK travel in the sidecar meta', async () => {
    const plaintext = Buffer.from('{"segment":true}\n');
    const sealed = await t.db.withRole('app_system', claims.system(), (tx) =>
      t.crypto.sealObject(tx, { bucket: 'audit-archive', key: 'BO-B/audit/x.jsonl', owner: { system: 'archive' }, plaintext }));
    await store.put('audit-archive', 'BO-B/audit/x.jsonl', sealed.ciphertext,
      { sha256Hex: sealed.sha256Hex, contentType: 'application/jsonl', dekWrapped: sealed.dekWrapped.toString('base64url') });
    const got = await store.get('audit-archive', 'BO-B/audit/x.jsonl');
    expect(Buffer.from(got.ciphertext).includes(plaintext)).toBe(false);
    const opened = await t.db.withRole('app_system', claims.system(), (tx) => t.crypto.openObject(tx, {
      bucket: 'audit-archive', key: 'BO-B/audit/x.jsonl', owner: { system: 'archive' }, ciphertext: got.ciphertext,
      sha256Hex: got.meta.sha256Hex, dekWrapped: Buffer.from(got.meta.dekWrapped as string, 'base64url') }));
    expect(Buffer.from(opened).equals(plaintext)).toBe(true);
  });
});
