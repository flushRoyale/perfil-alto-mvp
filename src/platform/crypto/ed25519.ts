// Ed25519 helpers (§5.6): signing keys for checkpoints, receipts, webhooks; lender request/report keys.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import { sha256Hex } from './hash.ts';

export interface Ed25519Jwk { kty: 'OKP'; crv: 'Ed25519'; x: string; kid: string; use: 'sig' }

const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

export function generateEd25519(): { privateKey: KeyObject; publicKey: KeyObject } {
  return generateKeyPairSync('ed25519');
}

/** Deterministic key from a 32-byte seed (test vaults only). */
export function ed25519FromSeed(seed: Uint8Array): { privateKey: KeyObject; publicKey: KeyObject } {
  if (seed.length !== 32) throw new RangeError('Ed25519 seed must be 32 bytes');
  const privateKey = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(seed)]), format: 'der', type: 'pkcs8' });
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

export function ed25519Sign(privateKey: KeyObject, data: Uint8Array): Buffer {
  return sign(null, data, privateKey);
}

/** False (never throws) on a malformed signature or a non-Ed25519 key. */
export function ed25519Verify(publicKey: KeyObject, data: Uint8Array, signature: Uint8Array): boolean {
  try {
    return publicKey.asymmetricKeyType === 'ed25519' && signature.length === 64 && verify(null, data, publicKey, signature);
  } catch {
    return false;
  }
}

/** Raw 32-byte public key. */
export function ed25519RawPublic(publicKey: KeyObject): Buffer {
  const jwk = publicKey.export({ format: 'jwk' });
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string') throw new TypeError('not an Ed25519 public key');
  return Buffer.from(jwk.x, 'base64url');
}

export function ed25519ToJwk(publicKey: KeyObject, kid: string): Ed25519Jwk {
  return { kty: 'OKP', crv: 'Ed25519', x: ed25519RawPublic(publicKey).toString('base64url'), kid, use: 'sig' };
}

export function ed25519FromJwk(jwk: { kty?: string; crv?: string; x?: string }): KeyObject {
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519' || typeof jwk.x !== 'string') throw new TypeError('not an Ed25519 JWK');
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: jwk.x }, format: 'jwk' });
}

/** Imports a PEM (SPKI) public key and checks it is Ed25519. */
export function ed25519PublicFromPem(pem: string): KeyObject {
  const k = createPublicKey(pem);
  if (k.asymmetricKeyType !== 'ed25519') throw new TypeError('not an Ed25519 key');
  return k;
}

/** Fingerprint used in boot checks and NN-3 tests: SHA-256 of the raw public key, hex. */
export function ed25519Fingerprint(publicKey: KeyObject): string {
  return sha256Hex(ed25519RawPublic(publicKey));
}
