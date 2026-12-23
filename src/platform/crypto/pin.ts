// PIN hashing (§5.5, ASVS V2.4 L3): Argon2id with a vault pepper (`secret`) and the borrower id as
// `associatedData`, so a hash copied onto another borrower never verifies. Never inside a transaction.
import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { uuidToBytes } from '../ids/uuidv7.ts';
import { assertOutsideTransaction } from '../db/txContext.ts';

export interface Argon2Params { memory: number /* KiB */; passes: number; parallelism: number; tagLength: number }
export type PinProfile = 'default' | 'test';

/** `default` ≈ 26 ms on the dev machine; `test` (m=8192, t=1) is allowed only when LAUNCH_MODE ≠ pilot (§5.5). */
export const PIN_PROFILES: { readonly [P in PinProfile]: Argon2Params } = {
  default: { memory: 65536, passes: 3, parallelism: 1, tagLength: 32 },
  test: { memory: 8192, passes: 1, parallelism: 1, tagLength: 32 },
};

export interface Pepper { version: number; secret: Buffer }

function run(pin: string, salt: Buffer, p: Argon2Params, pepper: Pepper, borrowerId: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2('argon2id', {
      message: Buffer.from(pin, 'utf8'), nonce: salt, parallelism: p.parallelism, tagLength: p.tagLength,
      memory: p.memory, passes: p.passes, secret: pepper.secret, associatedData: uuidToBytes(borrowerId),
    }, (err, key) => (err ? reject(err) : resolve(Buffer.from(key))));
  });
}

const b64 = (b: Buffer): string => b.toString('base64').replace(/=+$/, '');
const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

export interface ParsedPinHash { params: Argon2Params; salt: Buffer; hash: Buffer }

/** Parses `$argon2id$v=19$m=65536,t=3,p=1$<salt b64>$<hash b64>`. */
export function parsePinHash(stored: string): ParsedPinHash {
  const m = PHC.exec(stored);
  if (!m) throw new RangeError('not an argon2id PHC string');
  const hash = Buffer.from(m[5] as string, 'base64');
  return {
    params: { memory: Number(m[1]), passes: Number(m[2]), parallelism: Number(m[3]), tagLength: hash.length },
    salt: Buffer.from(m[4] as string, 'base64'),
    hash,
  };
}

/** Hashes a PIN. Store `hash` plus `pepperVersion` (the pepper itself never touches the DB). */
export async function hashPin(pin: string, o: { borrowerId: string; pepper: Pepper; profile?: PinProfile }): Promise<{ hash: string; pepperVersion: number }> {
  assertOutsideTransaction('hashPin');
  const p = PIN_PROFILES[o.profile ?? 'default'];
  const salt = randomBytes(16);
  const key = await run(pin, salt, p, o.pepper, o.borrowerId);
  return { hash: `$argon2id$v=19$m=${p.memory},t=${p.passes},p=${p.parallelism}$${b64(salt)}$${b64(key)}`, pepperVersion: o.pepper.version };
}

/** Recomputes with the stored parameters and the pepper of the stored version; constant-time comparison. */
export async function verifyPin(pin: string, stored: string, o: { borrowerId: string; pepper: Pepper }): Promise<boolean> {
  assertOutsideTransaction('verifyPin');
  let parsed: ParsedPinHash;
  try { parsed = parsePinHash(stored); } catch { return false; }
  if (parsed.params.memory > 262_144 || parsed.params.passes > 10 || parsed.params.parallelism > 4) return false;   // refuse absurd params
  const key = await run(pin, parsed.salt, parsed.params, o.pepper, o.borrowerId);
  return key.length === parsed.hash.length && timingSafeEqual(key, parsed.hash);
}

/** True when the stored hash uses other parameters or an older pepper than current (rehash on login, §5.5). */
export function pinNeedsRehash(stored: string, o: { profile: PinProfile; storedPepperVersion: number; currentPepperVersion: number }): boolean {
  if (o.storedPepperVersion !== o.currentPepperVersion) return true;
  try {
    const { params } = parsePinHash(stored);
    const want = PIN_PROFILES[o.profile];
    return params.memory !== want.memory || params.passes !== want.passes || params.parallelism !== want.parallelism || params.tagLength !== want.tagLength;
  } catch {
    return true;
  }
}

// ── PIN policy (§5.5) ────────────────────────────────────────────────────────────────────────────
/** 50 common 6-digit PINs (some are also caught by the pattern rules). */
export const COMMON_PINS: ReadonlySet<string> = new Set([
  '123456', '111111', '000000', '121212', '777777', '112233', '654321', '666666', '123123', '555555',
  '101010', '888888', '999999', '222222', '333333', '444444', '131313', '696969', '159753', '123321',
  '112211', '147258', '102030', '987654', '252525', '232323', '789456', '456789', '147852', '159357',
  '753951', '741852', '963852', '852456', '246810', '135790', '010101', '202020', '212121', '520520',
  '112358', '314159', '100100', '200000', '123654', '147369', '258456', '369258', '000001', '999000',
]);

export type PinPolicyViolation = 'format' | 'same_digit' | 'sequence' | 'repeated_group' | 'phone' | 'common';

/** Returns the first rule the PIN breaks, or null. Copy for any violation: err.auth.pin_weak. */
export function pinPolicyViolation(pin: string, o: { phoneE164?: string } = {}): PinPolicyViolation | null {
  if (!/^\d{6}$/.test(pin)) return 'format';
  if (/^(\d)\1{5}$/.test(pin)) return 'same_digit';
  const d = [...pin].map(Number);
  const steps = d.slice(1).map((x, i) => x - (d[i] as number));
  if (steps.every((s) => s === 1) || steps.every((s) => s === -1)) return 'sequence';
  if (/^(\d\d)\1\1$/.test(pin) || /^(\d{3})\1$/.test(pin)) return 'repeated_group';
  if (o.phoneE164 && o.phoneE164.replace(/\D/g, '').endsWith(pin)) return 'phone';
  if (COMMON_PINS.has(pin)) return 'common';
  return null;
}
