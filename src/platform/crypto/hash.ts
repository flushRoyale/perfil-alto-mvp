// Hashes, HMAC, HKDF and encodings (native node:crypto only, §22.1).
import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { IsoDate } from '../../contracts/primitives.ts';

export function sha256(data: Uint8Array | string): Buffer {
  return createHash('sha256').update(data).digest();
}

export function sha256Hex(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export function hmacSha256(key: Uint8Array, data: Uint8Array | string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

/** Constant-time equality; false (not an exception) on length mismatch. */
export function safeEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** HKDF-SHA256 (RFC 5869). */
export function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array | string, length: number): Buffer {
  return Buffer.from(hkdfSync('sha256', ikm, salt, typeof info === 'string' ? Buffer.from(info, 'utf8') : info, length));
}

/** Daily key for IP blind indexes (§5.4): HKDF(root, salt = empty, info = 'ip|YYYY-MM-DD'), 32 bytes. Unlinkable across days. */
export function dayKey(root: Uint8Array, day: IsoDate | string, label = 'ip'): Buffer {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new RangeError('dayKey: day must be YYYY-MM-DD');
  return hkdf(root, Buffer.alloc(0), `${label}|${day}`, 32);
}

export const b64url = {
  encode: (b: Uint8Array): string => Buffer.from(b).toString('base64url'),
  decode: (s: string): Buffer => {
    if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new RangeError('not base64url');
    return Buffer.from(s, 'base64url');
  },
};

/** Fills a buffer with zeros (key hygiene, §5.11). */
export function zeroize(b: Uint8Array | null | undefined): void {
  if (b) b.fill(0);
}
