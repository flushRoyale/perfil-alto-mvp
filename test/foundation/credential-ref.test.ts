// Regression (found in Phase B): the audit reference of a passkey credential must always pass the audit detail rule
// (§18.1: starts with a letter or digit, no 7+ digit run). base64url ids may start with '-' or '_', which made ~3 % of
// org-user enrollments fail with a 500.
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { credentialRef } from '../../src/platform/auth/org/index.tsx';

const RULE = /^[A-Za-z0-9][A-Za-z0-9_.:/#-]{0,79}$/;
const ok = (v: string): boolean => RULE.test(v) && !/\d{7,}/.test(v);

describe('credentialRef', () => {
  it('ids whose base64url starts with "-" or "_" still give a valid audit value', () => {
    expect(Buffer.from([0xfb, 0xff, 0x00]).toString('base64url')[0]).toBe('-');
    expect(Buffer.from([0xff, 0xff, 0x00]).toString('base64url')[0]).toBe('_');
    for (const id of [Buffer.from([0xfb, 0xff, 0x00, 1, 2, 3]), Buffer.from([0xff, 0xff, 0x00, 4, 5, 6])]) expect(ok(credentialRef(id))).toBe(true);
  });
  it('a 7+ digit run is cut', () => {
    const id = Buffer.from('12345678901234567890', 'base64url');
    expect(id.toString('base64url').slice(0, 16)).toMatch(/\d{7}/);
    expect(ok(credentialRef(id))).toBe(true);
  });
  it('10 000 random credential ids all pass', () => {
    for (let i = 0; i < 10_000; i++) expect(ok(credentialRef(randomBytes(16)))).toBe(true);
  });
});
