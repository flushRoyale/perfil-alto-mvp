import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { COMMON_PINS, PIN_PROFILES, hashPin, parsePinHash, pinNeedsRehash, pinPolicyViolation, verifyPin } from '../../src/platform/crypto/pin.ts';
import { DEV_PIN, PERSONAS } from '../../src/contracts/personas.ts';

const juana = PERSONAS.borrowers.juana.id;
const rosa = PERSONAS.borrowers.rosa.id;
const pepper = { version: 1, secret: randomBytes(32) };

describe('Argon2id PIN hashing (§5.5)', () => {
  it('stores the PHC string with the profile parameters and verifies with pepper + associatedData', async () => {
    const { hash, pepperVersion } = await hashPin(DEV_PIN, { borrowerId: juana, pepper, profile: 'test' });
    expect(pepperVersion).toBe(1);
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=8192,t=1,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    expect(parsePinHash(hash).params).toEqual(PIN_PROFILES.test);
    expect(await verifyPin(DEV_PIN, hash, { borrowerId: juana, pepper })).toBe(true);
    expect(await verifyPin('274916', hash, { borrowerId: juana, pepper })).toBe(false);
  });

  it('a hash copied onto another borrower never verifies (associatedData), nor with another pepper', async () => {
    const { hash } = await hashPin(DEV_PIN, { borrowerId: juana, pepper, profile: 'test' });
    expect(await verifyPin(DEV_PIN, hash, { borrowerId: rosa, pepper })).toBe(false);
    expect(await verifyPin(DEV_PIN, hash, { borrowerId: juana, pepper: { version: 2, secret: randomBytes(32) } })).toBe(false);
    expect(await verifyPin(DEV_PIN, 'garbage', { borrowerId: juana, pepper })).toBe(false);
  });

  it('the default profile is m=64 MiB, t=3, p=1, 32-byte tag', async () => {
    expect(PIN_PROFILES.default).toEqual({ memory: 65536, passes: 3, parallelism: 1, tagLength: 32 });
    const { hash } = await hashPin(DEV_PIN, { borrowerId: juana, pepper });
    expect(hash.startsWith('$argon2id$v=19$m=65536,t=3,p=1$')).toBe(true);
    expect(await verifyPin(DEV_PIN, hash, { borrowerId: juana, pepper })).toBe(true);
  });

  it('flags hashes for rehash when parameters or pepper version change', async () => {
    const { hash } = await hashPin(DEV_PIN, { borrowerId: juana, pepper, profile: 'test' });
    expect(pinNeedsRehash(hash, { profile: 'test', storedPepperVersion: 1, currentPepperVersion: 1 })).toBe(false);
    expect(pinNeedsRehash(hash, { profile: 'default', storedPepperVersion: 1, currentPepperVersion: 1 })).toBe(true);
    expect(pinNeedsRehash(hash, { profile: 'test', storedPepperVersion: 1, currentPepperVersion: 2 })).toBe(true);
  });
});

describe('PIN policy (§5.5)', () => {
  it('accepts DEV_PIN and rejects every weak pattern', () => {
    expect(pinPolicyViolation(DEV_PIN, { phoneE164: PERSONAS.borrowers.juana.phone })).toBeNull();
    expect(pinPolicyViolation('12345')).toBe('format');
    expect(pinPolicyViolation('12a456')).toBe('format');
    expect(pinPolicyViolation('777777')).toBe('same_digit');
    expect(pinPolicyViolation('123456')).toBe('sequence');
    expect(pinPolicyViolation('987654')).toBe('sequence');
    expect(pinPolicyViolation('121212')).toBe('repeated_group');
    expect(pinPolicyViolation('123123')).toBe('repeated_group');
    expect(pinPolicyViolation('000001', { phoneE164: '+59170000001' })).toBe('phone');
    expect(pinPolicyViolation('159753')).toBe('common');
    expect(COMMON_PINS.size).toBe(50);
  });
});
