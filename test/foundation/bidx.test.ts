import { describe, expect, it } from 'vitest';
import { normalizeCi, normalizeCode, normalizeCounterparty, normalizeDeviceSecret, normalizeIpPrefix, normalizePhone } from '../../src/platform/crypto/normalize.ts';
import { LocalKms } from '../../src/platform/kms/localKms.ts';

describe('blind-index normalization (§5.4)', () => {
  it('CI: NFKC, uppercase, strip separators, drop the department, keep the complement', () => {
    expect(normalizeCi('1234567-1B LP')).toBe('12345671B');
    expect(normalizeCi('9990012 LP')).toBe('9990012');
    expect(normalizeCi(' 9.990.012 ')).toBe('9990012');
    expect(normalizeCi('１２３４５６７－１ｂ ｓｃ')).toBe('12345671B');           // full-width (NFKC)
    expect(normalizeCi('1234567 1b')).toBe('12345671B');
    expect(normalizeCi('E-1234567')).toBe('E1234567');
    expect(() => normalizeCi('ABC')).toThrow();
  });

  it('phone, device, counterparty, IP prefix and codes', () => {
    expect(normalizePhone('+591 7000 0001')).toBe('+59170000001');
    expect(normalizePhone('70000001')).toBe('+59170000001');
    expect(() => normalizePhone('+59120000001')).toThrow();
    expect(normalizeDeviceSecret(Buffer.alloc(32, 1).toString('base64url'))).toHaveLength(32);
    expect(() => normalizeDeviceSecret('abcd')).toThrow();
    expect(normalizeCounterparty('bnb', '10-2345-678')).toBe('BNB:102345678');
    expect(normalizeCounterparty('Banco A:María  Pérez-López')).toBe('BANCOA:MARIA PEREZ LOPEZ');
    expect(normalizeIpPrefix('203.0.113.77')).toBe('203.0.113.0/24');
    expect(normalizeIpPrefix('::ffff:203.0.113.77')).toBe('203.0.113.0/24');
    expect(normalizeIpPrefix('2001:db8:abcd:12::1')).toBe('2001:db8:abcd::/48');
    expect(normalizeIpPrefix('2001:db8::1')).toBe('2001:db8:0::/48');
    expect(() => normalizeIpPrefix('999.1.1.1')).toThrow();
    expect(normalizeCode('k7m2-9qxd')).toBe('K7M29QXD');
    expect(normalizeCode(' 7kq2 ')).toBe('7KQ2');
    expect(normalizeCode('oil')).toBe('011');
  });

  it('the same CI in any format gives the same index; planes and days give different ones', () => {
    const boB = LocalKms.fromSeed({ plane: 'BO-B', seed: 'bidx-test' });
    const boA = LocalKms.fromSeed({ plane: 'BO-A', seed: 'bidx-test' });
    const idx = (k: LocalKms, ci: string) => k.hmac('ci', Buffer.from(normalizeCi(ci))).toString('hex');
    expect(idx(boB, '1234567-1B LP')).toBe(idx(boB, '12345671b'));
    expect(idx(boB, '1234567-1B LP')).not.toBe(idx(boA, '1234567-1B LP'));
    expect(boB.hmac('ci', Buffer.from('x'))).toHaveLength(32);
    const ip = Buffer.from(normalizeIpPrefix('203.0.113.77'));
    expect(boB.hmac('ip', ip, { day: '2026-10-12' }).equals(boB.hmac('ip', ip, { day: '2026-10-12' }))).toBe(true);
    expect(boB.hmac('ip', ip, { day: '2026-10-12' }).equals(boB.hmac('ip', ip, { day: '2026-10-13' }))).toBe(false);
    expect(() => boB.hmac('ip', ip)).toThrow();
    boB.destroy();
    boA.destroy();
  });
});
