// UUIDv7 (RFC 9562 §5.7; §4.1): 48-bit Unix ms + 12-bit monotonic counter + 62 random bits. Lowercase.
import { randomBytes, randomInt } from 'node:crypto';
import type { Uuid } from '../../contracts/primitives.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isUuid(s: unknown): s is Uuid {
  return typeof s === 'string' && UUID_RE.test(s);
}

export function uuidToBytes(u: string): Buffer {
  if (!UUID_RE.test(u.toLowerCase())) throw new RangeError('not a uuid');
  return Buffer.from(u.replace(/-/g, ''), 'hex');
}

export function bytesToUuid(b: Uint8Array): Uuid {
  if (b.length !== 16) throw new RangeError('uuid needs 16 bytes');
  const h = Buffer.from(b).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}` as Uuid;
}

/** Unix ms embedded in a UUIDv7. */
export function uuidV7Timestamp(u: string): number {
  return Number.parseInt(u.replace(/-/g, '').slice(0, 12), 16);
}

export type UuidV7Generator = () => Uuid;

/**
 * Generator with strict ordering inside one process: ids made in the same millisecond (or while the clock goes
 * backwards, e.g. a fake clock) share the last timestamp and increment the 12-bit counter; on overflow the
 * timestamp is advanced by 1 ms.
 */
export function createUuidV7Generator(nowMs: () => number = () => Date.now()): UuidV7Generator {
  let lastMs = -1;
  let counter = 0;
  return () => {
    let ms = Math.floor(nowMs());
    if (ms > lastMs) {
      lastMs = ms;
      counter = randomInt(2048);                       // top bit clear: room to increment
    } else {
      ms = lastMs;
      counter++;
      if (counter > 0xfff) { lastMs = ms = lastMs + 1; counter = randomInt(2048); }
    }
    const b = randomBytes(16);
    b.writeUIntBE(ms, 0, 6);
    b[6] = 0x70 | ((counter >> 8) & 0x0f);
    b[7] = counter & 0xff;
    b[8] = 0x80 | ((b[8] as number) & 0x3f);
    return bytesToUuid(b);
  };
}

/** Process-wide generator on the system clock. Platform code uses IdService.uuid() (clock-aware) instead. */
export const uuidv7: UuidV7Generator = createUuidV7Generator();
