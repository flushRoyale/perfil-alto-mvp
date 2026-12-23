// LocalKms (§5.2): the dev implementation of the Kms contract, backed by the per-plane vault directory.
// Refused in pilot (§5.11): a dev vault can never hold real-data keys.
import fs from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, randomBytes, type KeyObject } from 'node:crypto';
import type { HmacKeyName, KeyPurpose, Kms, SigningKeyName, WrapContext } from '../../contracts/adapters.ts';
import { wrapAad } from '../crypto/aead.ts';
import { dayKey, hkdf, hmacSha256, sha256Hex } from '../crypto/hash.ts';
import { ed25519Fingerprint, ed25519FromSeed, ed25519Sign, ed25519ToJwk, ed25519Verify, type Ed25519Jwk } from '../crypto/ed25519.ts';
import { assertVaultPermissions, keySetFor, planeSlug, readVaultMeta, type VaultPlane } from './vault.ts';

export class KmsError extends Error {
  constructor(message: string) { super(message); this.name = 'KmsError'; }
}

/** LocalKms in LAUNCH_MODE=pilot (boot exit 78, §5.11). */
export class LocalKmsRefusedError extends KmsError {
  constructor() { super('LocalKms is refused in LAUNCH_MODE=pilot: pilot needs the cloud KMS implementation of Kms'); this.name = 'LocalKmsRefusedError'; }
}

interface SigningKey { privateKey: KeyObject; publicKey: KeyObject; keyId: string }
type Versioned<T> = Map<number, T>;

interface KeyMaterial {
  kek: Versioned<Buffer>;
  hmac: Map<Exclude<HmacKeyName, 'ip'>, Versioned<Buffer>>;
  ipRoot: Versioned<Buffer>;
  pepper: Versioned<Buffer>;
  signing: Map<SigningKeyName, Versioned<SigningKey>>;
  created: Map<string, Date>;                                 // '<name>:<version>' → creation time
}

const WRAP_FORMAT = 0x01;
const live = new Set<LocalKms>();
let exitHookInstalled = false;

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', () => { for (const k of live) k.destroy(); });   // zero-fill keys (§5.11)
}

const latest = <T>(m: Versioned<T>): number => {
  if (m.size === 0) throw new KmsError('no key versions');
  return Math.max(...m.keys());
};

/** Key id of a signing key: 'bo-b-wh-1' (webhook, §5.1) / 'bo-b-ledger-1' / 'control-ledger-1'. */
export function signingKeyId(plane: VaultPlane, key: SigningKeyName, version: number): string {
  return `${planeSlug(plane)}-${key === 'webhook' ? 'wh' : 'ledger'}-${version}`;
}

export interface LocalKmsOptions { launchMode?: 'dev' | 'staging' | 'pilot' }

export class LocalKms implements Kms {
  readonly plane: VaultPlane;
  #m: KeyMaterial;
  #dayKeys = new Map<string, Buffer>();
  #destroyed = false;

  private constructor(plane: VaultPlane, material: KeyMaterial) {
    this.plane = plane;
    this.#m = material;
    if (!material.kek.size) throw new KmsError(`vault for ${plane} has no KEK`);
    live.add(this);
    installExitHook();
  }

  /** Opens `<vaultRoot>/<plane slug>/` (or exactly `dir`) after the permission checks. */
  static open(o: ({ vaultRoot: string; dir?: undefined } | { dir: string; vaultRoot?: undefined }) & { plane: VaultPlane } & LocalKmsOptions): LocalKms {
    if (o.launchMode === 'pilot') throw new LocalKmsRefusedError();
    const dir = o.dir ?? path.join(o.vaultRoot as string, planeSlug(o.plane));
    assertVaultPermissions(dir);
    const m: KeyMaterial = { kek: new Map(), hmac: new Map(), ipRoot: new Map(), pepper: new Map(), signing: new Map(), created: new Map() };
    const meta = readVaultMeta(dir);
    const read32 = (f: string): Buffer => {
      const b = fs.readFileSync(path.join(dir, f));
      if (b.length !== 32) throw new KmsError(`${f}: key must be 32 bytes`);
      return b;
    };
    const stamp = (name: string, v: number, f: string): void => {
      const iso = meta?.created[f];
      m.created.set(`${name}:${v}`, iso ? new Date(iso) : fs.statSync(path.join(dir, f)).mtime);
    };
    for (const f of fs.readdirSync(dir)) {
      let r: RegExpExecArray | null;
      if ((r = /^kek\.v(\d+)\.key$/.exec(f))) { const v = Number(r[1]); m.kek.set(v, read32(f)); stamp('kek', v, f); }
      else if ((r = /^hmac\.ip\.root\.v(\d+)\.key$/.exec(f))) { const v = Number(r[1]); m.ipRoot.set(v, read32(f)); stamp('hmac.ip', v, f); }
      else if ((r = /^hmac\.(ci|phone|device|counterparty|codes|session)\.v(\d+)\.key$/.exec(f))) {
        const name = r[1] as Exclude<HmacKeyName, 'ip'>; const v = Number(r[2]);
        if (!m.hmac.has(name)) m.hmac.set(name, new Map());
        m.hmac.get(name)?.set(v, read32(f)); stamp(`hmac.${name}`, v, f);
      } else if ((r = /^pepper\.pin\.v(\d+)\.key$/.exec(f))) { const v = Number(r[1]); m.pepper.set(v, read32(f)); stamp('pepper.pin', v, f); }
      else if ((r = /^ed25519\.(ledger|webhook)\.v(\d+)\.pem$/.exec(f))) {
        const name = r[1] as SigningKeyName; const v = Number(r[2]);
        const privateKey = createPrivateKey(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (privateKey.asymmetricKeyType !== 'ed25519') throw new KmsError(`${f}: not an Ed25519 key`);
        if (!m.signing.has(name)) m.signing.set(name, new Map());
        m.signing.get(name)?.set(v, { privateKey, publicKey: createPublicKey(privateKey), keyId: signingKeyId(o.plane, name, v) });
        stamp(`ed25519.${name}`, v, f);
      }
    }
    return new LocalKms(o.plane, m);
  }

  /**
   * Keys derived from a seed (tests and harness snapshots only): the same seed gives the same keys in every process,
   * different planes give different keys. Refused in pilot.
   */
  static fromSeed(o: { plane: VaultPlane; seed: string } & LocalKmsOptions): LocalKms {
    if (o.launchMode === 'pilot') throw new LocalKmsRefusedError();
    const derive = (label: string): Buffer => hkdf(Buffer.from(o.seed, 'utf8'), Buffer.from('perfilalto-test-vault', 'utf8'), `${o.plane}|${label}`, 32);
    const set = keySetFor(o.plane);
    const epoch = new Date('2026-01-01T00:00:00.000Z');
    const m: KeyMaterial = { kek: new Map([[1, derive('kek.v1')]]), hmac: new Map(), ipRoot: new Map(), pepper: new Map(), signing: new Map(), created: new Map([['kek:1', epoch]]) };
    for (const h of set.hmac) { m.hmac.set(h, new Map([[1, derive(`hmac.${h}.v1`)]])); m.created.set(`hmac.${h}:1`, epoch); }
    if (set.ipRoot) { m.ipRoot.set(1, derive('hmac.ip.root.v1')); m.created.set('hmac.ip:1', epoch); }
    if (set.pepper) { m.pepper.set(1, derive('pepper.pin.v1')); m.created.set('pepper.pin:1', epoch); }
    for (const s of set.signing) {
      const k = ed25519FromSeed(derive(`ed25519.${s}.v1`));
      m.signing.set(s, new Map([[1, { ...k, keyId: signingKeyId(o.plane, s, 1) }]]));
      m.created.set(`ed25519.${s}:1`, epoch);
    }
    return new LocalKms(o.plane, m);
  }

  #alive(): void {
    if (this.#destroyed) throw new KmsError('KMS destroyed');
  }

  #kekFor(version: number): Buffer {
    const k = this.#m.kek.get(version);
    if (!k) throw new KmsError(`KEK v${version} not available in ${this.plane}`);
    return k;
  }

  #wrap(plaintext: Uint8Array, ctx: WrapContext, kekVersion: number): Buffer {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.#kekFor(kekVersion), iv, { authTagLength: 16 });
    c.setAAD(Buffer.from(wrapAad(this.plane, ctx.kind, ctx.ownerId, ctx.version), 'utf8'));
    const body = Buffer.concat([c.update(plaintext), c.final()]);
    return Buffer.concat([Buffer.from([WRAP_FORMAT]), iv, body, c.getAuthTag()]);
  }

  async generateDataKey(_purpose: KeyPurpose, ctx: WrapContext): Promise<{ plaintext: Buffer; wrapped: Buffer; kekVersion: number }> {
    this.#alive();
    const kekVersion = latest(this.#m.kek);
    const plaintext = randomBytes(32);
    return { plaintext, wrapped: this.#wrap(plaintext, ctx, kekVersion), kekVersion };
  }

  async unwrap(wrapped: Buffer, ctx: WrapContext, kekVersion: number): Promise<Buffer> {
    this.#alive();
    if (wrapped.length !== 1 + 12 + 32 + 16 || wrapped[0] !== WRAP_FORMAT) throw new KmsError('malformed wrapped key');
    try {
      const d = createDecipheriv('aes-256-gcm', this.#kekFor(kekVersion), wrapped.subarray(1, 13), { authTagLength: 16 });
      d.setAAD(Buffer.from(wrapAad(this.plane, ctx.kind, ctx.ownerId, ctx.version), 'utf8'));
      d.setAuthTag(wrapped.subarray(wrapped.length - 16));
      return Buffer.concat([d.update(wrapped.subarray(13, wrapped.length - 16)), d.final()]);
    } catch (e) {
      if (e instanceof KmsError) throw e;
      throw new KmsError('unwrap failed (wrong plane, owner, version or KEK)');
    }
  }

  async rewrap(wrapped: Buffer, ctx: WrapContext, fromKekVersion: number): Promise<{ wrapped: Buffer; kekVersion: number }> {
    const p = await this.unwrap(wrapped, ctx, fromKekVersion);
    try {
      const kekVersion = latest(this.#m.kek);
      return { wrapped: this.#wrap(p, ctx, kekVersion), kekVersion };
    } finally {
      p.fill(0);
    }
  }

  hmac(key: HmacKeyName, data: Uint8Array, opts: { version?: number; day?: string } = {}): Buffer {
    this.#alive();
    if (key === 'ip') {
      if (!opts.day) throw new KmsError('hmac(ip) needs opts.day (daily key, §5.4)');
      const v = opts.version ?? latest(this.#m.ipRoot);
      const root = this.#m.ipRoot.get(v);
      if (!root) throw new KmsError(`hmac.ip.root v${v} not available in ${this.plane}`);
      const cacheKey = `${v}|${opts.day}`;
      let k = this.#dayKeys.get(cacheKey);
      if (!k) {
        k = dayKey(root, opts.day);
        if (this.#dayKeys.size > 64) { for (const old of this.#dayKeys.values()) old.fill(0); this.#dayKeys.clear(); }
        this.#dayKeys.set(cacheKey, k);
      }
      return hmacSha256(k, data);
    }
    const versions = this.#m.hmac.get(key);
    if (!versions) throw new KmsError(`hmac key ${key} not available in ${this.plane}`);
    const v = opts.version ?? latest(versions);
    const k = versions.get(v);
    if (!k) throw new KmsError(`hmac key ${key} v${v} not available in ${this.plane}`);
    return hmacSha256(k, data);
  }

  sign(key: SigningKeyName, data: Uint8Array): { signature: Buffer; keyId: string } {
    this.#alive();
    const versions = this.#m.signing.get(key);
    if (!versions) throw new KmsError(`signing key ${key} not available in ${this.plane}`);
    const k = versions.get(latest(versions)) as SigningKey;
    return { signature: ed25519Sign(k.privateKey, data), keyId: k.keyId };
  }

  verify(keyId: string, data: Uint8Array, signature: Uint8Array): boolean {
    for (const versions of this.#m.signing.values()) {
      for (const k of versions.values()) if (k.keyId === keyId) return ed25519Verify(k.publicKey, data, signature);
    }
    return false;
  }

  /** Every published signing key (all versions of ledger and webhook; old versions stay published, §5.9). */
  publicJwks(): { keys: Ed25519Jwk[] } {
    const keys: Ed25519Jwk[] = [];
    for (const name of ['ledger', 'webhook'] as const) {
      const versions = this.#m.signing.get(name);
      if (!versions) continue;
      for (const v of [...versions.keys()].sort((a, b) => a - b)) {
        const k = versions.get(v) as SigningKey;
        keys.push(ed25519ToJwk(k.publicKey, k.keyId));
      }
    }
    return { keys };
  }

  /** Public key of a signing key id (receipt/checkpoint verification tools). */
  publicKey(keyId: string): KeyObject | null {
    for (const versions of this.#m.signing.values()) for (const k of versions.values()) if (k.keyId === keyId) return k.publicKey;
    return null;
  }

  pinPepper(version?: number): { version: number; secret: Buffer } {
    this.#alive();
    if (this.#m.pepper.size === 0) throw new KmsError(`no PIN pepper in ${this.plane}`);
    const v = version ?? latest(this.#m.pepper);
    const secret = this.#m.pepper.get(v);
    if (!secret) throw new KmsError(`PIN pepper v${v} not available in ${this.plane}`);
    return { version: v, secret };
  }

  keyAges(): readonly { name: string; version: number; createdAt: Date }[] {
    return [...this.#m.created.entries()].map(([k, createdAt]) => {
      const i = k.lastIndexOf(':');
      return { name: `${planeSlug(this.plane)}/${k.slice(0, i)}`, version: Number(k.slice(i + 1)), createdAt };
    }).sort((a, b) => a.name.localeCompare(b.name) || a.version - b.version);
  }

  /** SHA-256 fingerprints of every key (boot check: planes never share a KEK; NN-3 asserts all differ). */
  fingerprints(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [v, k] of this.#m.kek) out[`kek.v${v}`] = sha256Hex(k);
    for (const [n, vs] of this.#m.hmac) for (const [v, k] of vs) out[`hmac.${n}.v${v}`] = sha256Hex(k);
    for (const [v, k] of this.#m.ipRoot) out[`hmac.ip.root.v${v}`] = sha256Hex(k);
    for (const [v, k] of this.#m.pepper) out[`pepper.pin.v${v}`] = sha256Hex(k);
    for (const [n, vs] of this.#m.signing) for (const [v, k] of vs) out[`ed25519.${n}.v${v}`] = ed25519Fingerprint(k.publicKey);
    return out;
  }

  /** Zero-fills every secret (process exit, tests). */
  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    for (const k of this.#m.kek.values()) k.fill(0);
    for (const vs of this.#m.hmac.values()) for (const k of vs.values()) k.fill(0);
    for (const k of this.#m.ipRoot.values()) k.fill(0);
    for (const k of this.#m.pepper.values()) k.fill(0);
    for (const k of this.#dayKeys.values()) k.fill(0);
    this.#dayKeys.clear();
    live.delete(this);
  }
}
