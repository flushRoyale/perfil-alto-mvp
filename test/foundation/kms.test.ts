import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalKms, LocalKmsRefusedError, VaultPermissionError, createBackupKek, createDevVault, readBackupKek, vaultPermissionProblems } from '../../src/platform/kms/index.ts';
import type { WrapContext } from '../../src/contracts/adapters.ts';

const roots: string[] = [];
function tempVault(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-vault-'));
  fs.chmodSync(root, 0o700);
  roots.push(root);
  return root;
}
afterEach(() => { for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true }); });

const ctx: WrapContext = { kind: 'borrower', ownerId: '0192f0aa-0000-7000-8000-000000000001', version: 1 };

describe('dev vault + LocalKms (§5.1, §5.2, §5.11)', () => {
  it('creates the §5.1 layout with 0700/0600 permissions, idempotently', () => {
    const root = tempVault();
    const created = createDevVault({ root, plane: 'BO-B', now: new Date('2026-10-12T14:00:00.000Z') });
    expect(created.sort()).toEqual([
      'ed25519.ledger.v1.pem', 'ed25519.ledger.v1.pub', 'ed25519.webhook.v1.pem', 'ed25519.webhook.v1.pub',
      'hmac.ci.v1.key', 'hmac.codes.v1.key', 'hmac.counterparty.v1.key', 'hmac.device.v1.key', 'hmac.ip.root.v1.key',
      'hmac.phone.v1.key', 'hmac.session.v1.key', 'kek.v1.key', 'pepper.pin.v1.key',
    ]);
    expect(createDevVault({ root, plane: 'BO-B' })).toEqual([]);
    const control = createDevVault({ root, plane: 'control' }).sort();
    expect(control).toEqual(['ed25519.ledger.v1.pem', 'ed25519.ledger.v1.pub', 'hmac.codes.v1.key', 'hmac.ip.root.v1.key', 'hmac.session.v1.key', 'kek.v1.key']);
    const dir = path.join(root, 'bo-b');
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    expect(fs.statSync(path.join(dir, 'kek.v1.key')).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.join(dir, 'kek.v1.key')).size).toBe(32);
    expect(vaultPermissionProblems(dir)).toEqual([]);
  });

  it('refuses a vault directory or key file with permissions wider than 0700 / 0600, and symlinks', () => {
    const root = tempVault();
    createDevVault({ root, plane: 'BO-B' });
    const dir = path.join(root, 'bo-b');
    expect(() => LocalKms.open({ vaultRoot: root, plane: 'BO-B' }).destroy()).not.toThrow();
    fs.chmodSync(dir, 0o750);
    expect(() => LocalKms.open({ vaultRoot: root, plane: 'BO-B' })).toThrow(VaultPermissionError);
    fs.chmodSync(dir, 0o700);
    fs.chmodSync(path.join(dir, 'pepper.pin.v1.key'), 0o644);
    expect(() => LocalKms.open({ vaultRoot: root, plane: 'BO-B' })).toThrow(/pepper\.pin\.v1\.key: mode 644/);
    fs.chmodSync(path.join(dir, 'pepper.pin.v1.key'), 0o400);                  // narrower is fine
    expect(() => LocalKms.open({ vaultRoot: root, plane: 'BO-B' }).destroy()).not.toThrow();
    fs.chmodSync(path.join(dir, 'kek.v1.key'), 0o700);                         // executable bit
    expect(() => LocalKms.open({ vaultRoot: root, plane: 'BO-B' })).toThrow(VaultPermissionError);
    fs.chmodSync(path.join(dir, 'kek.v1.key'), 0o600);
    fs.symlinkSync(path.join(dir, 'kek.v1.key'), path.join(dir, 'kek.v2.key'));
    expect(() => LocalKms.open({ vaultRoot: root, plane: 'BO-B' })).toThrow(/symlink/);
    expect(() => LocalKms.open({ vaultRoot: root, plane: 'BO-A' })).toThrow(/missing/);
  });

  it('refuses LocalKms in pilot', () => {
    const root = tempVault();
    createDevVault({ root, plane: 'BO-B' });
    expect(() => LocalKms.open({ vaultRoot: root, plane: 'BO-B', launchMode: 'pilot' })).toThrow(LocalKmsRefusedError);
    expect(() => LocalKms.fromSeed({ plane: 'BO-B', seed: 'x', launchMode: 'pilot' })).toThrow(LocalKmsRefusedError);
  });

  it('envelope: generateDataKey / unwrap / rewrap bound to plane, kind, owner and version', async () => {
    const root = tempVault();
    createDevVault({ root, plane: 'BO-B' });
    createDevVault({ root, plane: 'control' });
    const kms = LocalKms.open({ vaultRoot: root, plane: 'BO-B' });
    const other = LocalKms.open({ vaultRoot: root, plane: 'control' });
    const { plaintext, wrapped, kekVersion } = await kms.generateDataKey('borrower', ctx);
    expect(plaintext).toHaveLength(32);
    expect(kekVersion).toBe(1);
    expect((await kms.unwrap(wrapped, ctx, 1)).equals(plaintext)).toBe(true);
    await expect(kms.unwrap(wrapped, { ...ctx, ownerId: '0192f0aa-0000-7000-8000-000000000002' }, 1)).rejects.toThrow(/unwrap failed/);
    await expect(kms.unwrap(wrapped, { ...ctx, version: 2 }, 1)).rejects.toThrow(/unwrap failed/);
    await expect(kms.unwrap(wrapped, { ...ctx, kind: 'system' }, 1)).rejects.toThrow(/unwrap failed/);
    await expect(other.unwrap(wrapped, ctx, 1)).rejects.toThrow(/unwrap failed/);
    await expect(kms.unwrap(wrapped, ctx, 2)).rejects.toThrow(/KEK v2/);
    const re = await kms.rewrap(wrapped, ctx, 1);
    expect(re.wrapped.equals(wrapped)).toBe(false);
    expect((await kms.unwrap(re.wrapped, ctx, re.kekVersion)).equals(plaintext)).toBe(true);
    kms.destroy();
    other.destroy();
  });

  it('KEK rotation: a v2 KEK file becomes the wrapping key; v1 still unwraps old keys', async () => {
    const root = tempVault();
    createDevVault({ root, plane: 'BO-B' });
    const k1 = LocalKms.open({ vaultRoot: root, plane: 'BO-B' });
    const { plaintext, wrapped } = await k1.generateDataKey('borrower', ctx);
    k1.destroy();
    fs.writeFileSync(path.join(root, 'bo-b', 'kek.v2.key'), Buffer.alloc(32, 9), { mode: 0o600 });
    const k2 = LocalKms.open({ vaultRoot: root, plane: 'BO-B' });
    const re = await k2.rewrap(wrapped, ctx, 1);
    expect(re.kekVersion).toBe(2);
    expect((await k2.unwrap(re.wrapped, ctx, 2)).equals(plaintext)).toBe(true);
    expect(k2.keyAges().filter((a) => a.name === 'bo-b/kek').map((a) => a.version)).toEqual([1, 2]);
    k2.destroy();
  });

  it('HMAC, signing, JWKS, pepper, key ages and fingerprints', () => {
    const root = tempVault();
    createDevVault({ root, plane: 'BO-B', now: new Date('2026-10-12T14:00:00.000Z') });
    createDevVault({ root, plane: 'control' });
    const kms = LocalKms.open({ vaultRoot: root, plane: 'BO-B' });
    const ctl = LocalKms.open({ vaultRoot: root, plane: 'control' });
    expect(kms.hmac('codes', Buffer.from('otp:1:123456'))).toHaveLength(32);
    expect(() => ctl.hmac('ci', Buffer.from('x'))).toThrow(/not available in control/);
    const s = kms.sign('webhook', Buffer.from('payload'));
    expect(s.keyId).toBe('bo-b-wh-1');
    expect(kms.verify('bo-b-wh-1', Buffer.from('payload'), s.signature)).toBe(true);
    expect(kms.verify('bo-b-ledger-1', Buffer.from('payload'), s.signature)).toBe(false);
    expect(kms.verify('nope', Buffer.from('payload'), s.signature)).toBe(false);
    expect(ctl.sign('ledger', Buffer.from('x')).keyId).toBe('control-ledger-1');
    expect(() => ctl.sign('webhook', Buffer.from('x'))).toThrow();
    const jwks = kms.publicJwks();
    expect(jwks.keys.map((k) => k.kid)).toEqual(['bo-b-ledger-1', 'bo-b-wh-1']);
    expect(jwks.keys[0]).toMatchObject({ kty: 'OKP', crv: 'Ed25519', use: 'sig' });
    expect(kms.pinPepper()).toMatchObject({ version: 1 });
    expect(kms.pinPepper().secret).toHaveLength(32);
    expect(() => ctl.pinPepper()).toThrow();
    expect(kms.keyAges().find((a) => a.name === 'bo-b/kek')?.createdAt.toISOString()).toBe('2026-10-12T14:00:00.000Z');
    const f1 = kms.fingerprints();
    const f2 = ctl.fingerprints();
    expect(f1['kek.v1']).not.toBe(f2['kek.v1']);
    expect(Object.keys(f1)).toHaveLength(11);
    const pepper = kms.pinPepper().secret;
    kms.destroy();
    expect(pepper.equals(Buffer.alloc(32))).toBe(true);                        // zero-filled
    expect(() => kms.hmac('codes', Buffer.from('x'))).toThrow(/destroyed/);
    ctl.destroy();
  });

  it('seeded test KMS: deterministic per seed, distinct per plane', async () => {
    const a = LocalKms.fromSeed({ plane: 'BO-B', seed: 's1' });
    const b = LocalKms.fromSeed({ plane: 'BO-B', seed: 's1' });
    const c = LocalKms.fromSeed({ plane: 'BO-A', seed: 's1' });
    expect(a.fingerprints()).toEqual(b.fingerprints());
    for (const [k, fp] of Object.entries(a.fingerprints())) expect(c.fingerprints()[k]).not.toBe(fp);
    const { plaintext, wrapped } = await a.generateDataKey('borrower', ctx);
    expect((await b.unwrap(wrapped, ctx, 1)).equals(plaintext)).toBe(true);
    for (const k of [a, b, c]) k.destroy();
  });

  it('backup KEK lives in its own vault directory', () => {
    const root = tempVault();
    createBackupKek({ root });
    expect(readBackupKek(root)).toMatchObject({ version: 1 });
    fs.chmodSync(path.join(root, 'backup'), 0o755);
    expect(() => readBackupKek(root)).toThrow(VaultPermissionError);
  });
});
