// AES-256-GCM ciphertext format v1 (§5.3), used for fields, objects and wrapped object DEKs.
//   0 format=0x01 · 1 alg=0x01 · 2..17 key ref (16 B) · 18..19 key version (uint16 BE) · 20..31 IV · ciphertext ‖ tag(16)
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { PlaneId } from '../../contracts/primitives.ts';

export const CT_FORMAT_V1 = 0x01;
export const CT_ALG_AES_256_GCM = 0x01;
export const CT_HEADER_LEN = 32;
export const GCM_TAG_LEN = 16;

export interface CiphertextHeader { format: number; alg: number; keyRef: Buffer; keyVersion: number; iv: Buffer }

/** Decryption failed: wrong key, wrong AAD (moved between rows/columns/planes) or tampered bytes. */
export class DecryptError extends Error {
  constructor(reason: string) { super(`decrypt failed: ${reason}`); this.name = 'DecryptError'; }
}

export function parseHeader(buf: Uint8Array): CiphertextHeader {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  if (b.length < CT_HEADER_LEN + GCM_TAG_LEN) throw new DecryptError('too short');
  if (b[0] !== CT_FORMAT_V1) throw new DecryptError('unknown format');
  if (b[1] !== CT_ALG_AES_256_GCM) throw new DecryptError('unknown alg');
  return { format: b[0], alg: b[1], keyRef: Buffer.from(b.subarray(2, 18)), keyVersion: b.readUInt16BE(18), iv: Buffer.from(b.subarray(20, 32)) };
}

const toBuf = (aad: string | Uint8Array): Buffer => (typeof aad === 'string' ? Buffer.from(aad, 'utf8') : Buffer.from(aad));

/** Encrypts with a fresh random 96-bit IV (crypto.randomBytes). */
export function sealV1(key: Uint8Array, keyRef: Uint8Array, keyVersion: number, plaintext: Uint8Array, aad: string | Uint8Array): Buffer {
  if (key.length !== 32) throw new RangeError('AES-256 key must be 32 bytes');
  if (keyRef.length !== 16) throw new RangeError('key ref must be 16 bytes');
  if (!Number.isInteger(keyVersion) || keyVersion < 0 || keyVersion > 0xffff) throw new RangeError('key version must be uint16');
  const iv = randomBytes(12);
  const header = Buffer.alloc(CT_HEADER_LEN);
  header[0] = CT_FORMAT_V1;
  header[1] = CT_ALG_AES_256_GCM;
  Buffer.from(keyRef).copy(header, 2);
  header.writeUInt16BE(keyVersion, 18);
  iv.copy(header, 20);
  const c = createCipheriv('aes-256-gcm', key, iv, { authTagLength: GCM_TAG_LEN });
  c.setAAD(toBuf(aad));
  const body = Buffer.concat([c.update(plaintext), c.final()]);
  return Buffer.concat([header, body, c.getAuthTag()]);
}

/** Decrypts a v1 ciphertext; DecryptError on any failure (never returns unauthenticated bytes). */
export function openV1(key: Uint8Array, buf: Uint8Array, aad: string | Uint8Array): Buffer {
  const h = parseHeader(buf);
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  const body = b.subarray(CT_HEADER_LEN, b.length - GCM_TAG_LEN);
  const tag = b.subarray(b.length - GCM_TAG_LEN);
  try {
    const d = createDecipheriv('aes-256-gcm', key, h.iv, { authTagLength: GCM_TAG_LEN });
    d.setAAD(toBuf(aad));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(body), d.final()]);
  } catch {
    throw new DecryptError('authentication failed');
  }
}

type PlaneLike = PlaneId | 'control';

/** AAD for fields: "pa1|<plane>|<table>|<column>|<row id>" (§5.3). */
export function fieldAad(plane: PlaneLike, table: string, column: string, rowId: string): string {
  for (const p of [table, column, rowId]) if (p.includes('|')) throw new RangeError('AAD parts may not contain "|"');
  return `pa1|${plane}|${table}|${column}|${rowId}`;
}

/** AAD for objects: "pa1obj|<plane>|<bucket>|<object key>|<sha256 of plaintext, hex>" (§5.3). */
export function objectAad(plane: PlaneLike, bucket: string, key: string, sha256Hex: string): string {
  if (!/^[0-9a-f]{64}$/.test(sha256Hex)) throw new RangeError('sha256Hex must be 64 lowercase hex characters');
  if (bucket.includes('|') || key.includes('|')) throw new RangeError('AAD parts may not contain "|"');
  return `pa1obj|${plane}|${bucket}|${key}|${sha256Hex}`;
}

/** AAD for key wrapping: "wrap|<plane>|<kind>|<owner-id>|<version>" (§5.1). */
export function wrapAad(plane: PlaneLike, kind: string, ownerId: string, version: number): string {
  if (kind.includes('|') || ownerId.includes('|')) throw new RangeError('AAD parts may not contain "|"');
  return `wrap|${plane}|${kind}|${ownerId}|${version}`;
}
