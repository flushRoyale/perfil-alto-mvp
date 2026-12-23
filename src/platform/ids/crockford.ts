// Crockford base32 (§5.7): alphabet without I, L, O, U; input is case-insensitive with O→0 and I/L→1.
import { randomInt } from 'node:crypto';

export const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const VALID = /^[0-9A-HJKMNP-TV-Z]*$/;

/** Uniform random Crockford string of `length` characters (crypto.randomInt). */
export function randomCrockford(length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) out += CROCKFORD_ALPHABET[randomInt(32)];
  return out;
}

/** Uppercases, removes spaces and hyphens, maps O→0 and I/L→1. Does not validate. */
export function normalizeCrockford(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

/** True when `s` (already normalized) only uses the Crockford alphabet and, if given, has `length` characters. */
export function isCrockford(s: string, length?: number): boolean {
  return VALID.test(s) && (length === undefined || s.length === length);
}

/** Encodes bytes as Crockford base32, big-endian, left-padded so every 5-bit group is complete (ULID style). */
export function encodeCrockford(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  const chars = Math.ceil((bytes.length * 8) / 5);
  let n = BigInt('0x' + Buffer.from(bytes).toString('hex'));
  const out: string[] = new Array<string>(chars);
  for (let i = chars - 1; i >= 0; i--) {
    out[i] = CROCKFORD_ALPHABET[Number(n & 31n)] as string;
    n >>= 5n;
  }
  return out.join('');
}

/** Formats an 8-character code as XXXX-XXXX (share codes, §5.7). */
export function formatCode4x4(code: string): string {
  const c = normalizeCrockford(code);
  if (c.length !== 8) throw new RangeError('code must have 8 characters');
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}
