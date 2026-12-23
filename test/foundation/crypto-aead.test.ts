import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { CT_HEADER_LEN, DecryptError, fieldAad, objectAad, openV1, parseHeader, sealV1, wrapAad } from '../../src/platform/crypto/aead.ts';

const hex = (s: string): Buffer => Buffer.from(s, 'hex');

describe('AES-256-GCM ciphertext format v1 (§5.3)', () => {
  it('decrypts the AES-256 GCM test vector (McGrew–Viega test case 16) inside the v1 envelope', () => {
    const key = hex('feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308');
    const iv = hex('cafebabefacedbaddecaf888');
    const aad = hex('feedfacedeadbeeffeedfacedeadbeefabaddad2');
    const ct = hex('522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662');
    const tag = hex('76fc6ece0f4e1768cddf8853bb2d551b');
    const header = Buffer.concat([Buffer.from([0x01, 0x01]), Buffer.alloc(16), Buffer.from([0, 0]), iv]);
    const plain = openV1(key, Buffer.concat([header, ct, tag]), aad);
    expect(plain.toString('hex')).toBe('d9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39');
  });

  it('writes the exact header layout and a fresh random IV each time', () => {
    const key = randomBytes(32);
    const ref = Buffer.from('0192f0aa00007000800000000000000a', 'hex');
    const a = sealV1(key, ref, 3, Buffer.from('hola'), 'aad');
    const b = sealV1(key, ref, 3, Buffer.from('hola'), 'aad');
    const h = parseHeader(a);
    expect(a[0]).toBe(0x01);
    expect(a[1]).toBe(0x01);
    expect(h.keyRef.equals(ref)).toBe(true);
    expect(h.keyVersion).toBe(3);
    expect(a.length).toBe(CT_HEADER_LEN + 4 + 16);
    expect(h.iv.equals(parseHeader(b).iv)).toBe(false);
    expect(openV1(key, a, 'aad').toString()).toBe('hola');
  });

  it('fails on AAD mismatch: moving a ciphertext to another row, column or plane, or tampering, never decrypts', () => {
    const key = randomBytes(32);
    const ref = randomBytes(16);
    const aad = fieldAad('BO-B', 'borrower_identity', 'full_name_enc', '0192f0aa-0000-7000-8000-000000000001');
    expect(aad).toBe('pa1|BO-B|borrower_identity|full_name_enc|0192f0aa-0000-7000-8000-000000000001');
    const ct = sealV1(key, ref, 1, Buffer.from('Juana Mamani Quispe'), aad);
    expect(() => openV1(key, ct, fieldAad('BO-B', 'borrower_identity', 'full_name_enc', '0192f0aa-0000-7000-8000-000000000002'))).toThrow(DecryptError);
    expect(() => openV1(key, ct, fieldAad('BO-B', 'borrower_identity', 'ci_enc', '0192f0aa-0000-7000-8000-000000000001'))).toThrow(DecryptError);
    expect(() => openV1(key, ct, fieldAad('BO-A', 'borrower_identity', 'full_name_enc', '0192f0aa-0000-7000-8000-000000000001'))).toThrow(DecryptError);
    expect(() => openV1(randomBytes(32), ct, aad)).toThrow(DecryptError);
    const tampered = Buffer.from(ct);
    tampered[CT_HEADER_LEN] = (tampered[CT_HEADER_LEN] as number) ^ 0x01;
    expect(() => openV1(key, tampered, aad)).toThrow(DecryptError);
    const badFormat = Buffer.from(ct);
    badFormat[0] = 0x02;
    expect(() => openV1(key, badFormat, aad)).toThrow(DecryptError);
  });

  it('builds the object and wrap AADs exactly', () => {
    const sha = 'a'.repeat(64);
    expect(objectAad('BO-B', 'documents', 'b/1', sha)).toBe(`pa1obj|BO-B|documents|b/1|${sha}`);
    expect(wrapAad('BO-B', 'borrower', 'x', 1)).toBe('wrap|BO-B|borrower|x|1');
    expect(() => fieldAad('BO-B', 't', 'c|d', 'r')).toThrow();
    expect(() => objectAad('BO-B', 'documents', 'k', 'XYZ')).toThrow();
  });
});
