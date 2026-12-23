import { describe, expect, it } from 'vitest';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { ed25519FromJwk, ed25519FromSeed, ed25519Sign, ed25519ToJwk, ed25519Verify, generateEd25519 } from '../../src/platform/crypto/ed25519.ts';
import { signDetachedJws, verifyDetachedJws } from '../../src/platform/crypto/jws.ts';
import {
  HTTPSIG_COMPONENTS, contentDigest, parseSignatureHeaders, serializeSignatureParams, signHttpMessage, signatureBase, verifyHttpMessage,
  type HttpMessage,
} from '../../src/platform/crypto/httpsig.ts';
import { dayKey, hkdf } from '../../src/platform/crypto/hash.ts';

const hex = (s: string): Buffer => Buffer.from(s, 'hex');

describe('Ed25519 (§5.6)', () => {
  it('RFC 8032 test vector 1', () => {
    const { privateKey, publicKey } = ed25519FromSeed(hex('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60'));
    expect(ed25519ToJwk(publicKey, 'k').x).toBe(hex('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a').toString('base64url'));
    const sig = ed25519Sign(privateKey, new Uint8Array());
    expect(sig.toString('hex')).toBe('e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b');
    expect(ed25519Verify(publicKey, new Uint8Array(), sig)).toBe(true);
    expect(ed25519Verify(publicKey, Buffer.from('x'), sig)).toBe(false);
    expect(ed25519Verify(publicKey, new Uint8Array(), sig.subarray(1))).toBe(false);
  });

  it('RFC 9421 Appendix B.2.6 signature with test-key-ed25519', () => {
    // secrets-scan: allow RFC 9421 Appendix B.1.4 published test key (test-key-ed25519), not a secret
    const privateKey = createPrivateKey('-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIJ+DYvh6SEqVTm50DFtMDoQikTmiCqirVv9mWG9qfSnF\n-----END PRIVATE KEY-----\n');
    // secrets-scan: allow RFC 9421 Appendix B.1.4 public key
    const publicKey = createPublicKey('-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAJrQLj5P/89iXES9+vFgrIy29clF9CC/oPPsw3c5D0bs=\n-----END PUBLIC KEY-----\n');
    const base = [
      '"date": Tue, 20 Apr 2021 02:07:55 GMT', '"@method": POST', '"@path": /foo', '"@authority": example.com',
      '"content-type": application/json', '"content-length": 18',
      '"@signature-params": ("date" "@method" "@path" "@authority" "content-type" "content-length");created=1618884473;keyid="test-key-ed25519"',
    ].join('\n');
    const sig = ed25519Sign(privateKey, Buffer.from(base));
    expect(sig.toString('base64')).toBe('wqcAqbmYJ2ji2glfAMaRy4gruYYnx2nEFN2HN6jrnDnQCK1u02Gb04v9EDgwUPiu4A0w6vuQv5lIp5WPpBKRCw==');
    expect(ed25519Verify(publicKey, Buffer.from(base), sig)).toBe(true);
    expect(ed25519FromJwk(ed25519ToJwk(publicKey, 'x')).equals(publicKey)).toBe(true);
  });
});

describe('RFC 9421 subset (§8.5)', () => {
  const lender = generateEd25519();
  const body = Buffer.from('{"hello": "world"}');
  const post = (): HttpMessage => ({
    method: 'post', targetUri: 'https://localhost:8443/v0/loans/BCA-L-000981/repayments',
    headers: {
      Authorization: 'Bearer rat_x', 'X-Purpose': 'repayment_reporting', 'Content-Digest': contentDigest(body),
      'Idempotency-Key': '5c0c8a3e-7a7e-4c38-9e4d-2b1f7f6a0d11',
    },
  });
  const now = new Date('2025-10-12T14:32:05.000Z');
  const created = Math.floor(now.getTime() / 1000);

  it('Content-Digest matches RFC 9530 and the §8.5 example', () => {
    expect(contentDigest(body)).toBe('sha-256=:X48E9qOokqqrvdts8nOJRJN3OWDUoyWxBf7kbu9DBPE=:');
  });

  it('builds the exact §8.5 signature base (absent optional headers sign as "-")', () => {
    const p = serializeSignatureParams(HTTPSIG_COMPONENTS.post, { created: 1760279525, keyid: 'bancoa-req-2026', alg: 'ed25519', nonce: 'mDhd4f1oS5q2o3Zx8m4r2w' });
    expect(signatureBase(post(), HTTPSIG_COMPONENTS.post, p)).toBe([
      '"@method": POST',
      '"@target-uri": https://localhost:8443/v0/loans/BCA-L-000981/repayments',
      '"authorization": Bearer rat_x',
      '"x-purpose": repayment_reporting',
      '"x-application-ref": -',
      '"content-digest": sha-256=:X48E9qOokqqrvdts8nOJRJN3OWDUoyWxBf7kbu9DBPE=:',
      '"idempotency-key": 5c0c8a3e-7a7e-4c38-9e4d-2b1f7f6a0d11',
      '"@signature-params": ("@method" "@target-uri" "authorization" "x-purpose" "x-application-ref" "content-digest" "idempotency-key");created=1760279525;keyid="bancoa-req-2026";alg="ed25519";nonce="mDhd4f1oS5q2o3Zx8m4r2w"',
    ].join('\n'));
  });

  const signed = (msg: HttpMessage, at = created): HttpMessage => {
    const h = signHttpMessage(msg, { components: HTTPSIG_COMPONENTS.post, keyId: 'bancoa-req-2026', privateKey: lender.privateKey, created: at });
    return { ...msg, headers: { ...msg.headers, 'Signature-Input': h['signature-input'], Signature: h.signature } };
  };
  const verify = (msg: HttpMessage, extra: Partial<Parameters<typeof verifyHttpMessage>[1]> = {}) =>
    verifyHttpMessage(msg, { required: HTTPSIG_COMPONENTS.post, now, resolveKey: (k) => (k === 'bancoa-req-2026' ? lender.publicKey : null), body, ...extra });

  it('signs and verifies; headers have the sig1 shapes', async () => {
    const m = signed(post());
    expect(m.headers['Signature-Input']).toMatch(/^sig1=\("@method" .*\);created=\d+;keyid="bancoa-req-2026";alg="ed25519";nonce="[A-Za-z0-9_-]{22}"$/);
    expect(m.headers.Signature).toMatch(/^sig1=:[A-Za-z0-9+/]{86}==:$/);
    expect(parseSignatureHeaders(m.headers['Signature-Input'], m.headers.Signature)?.components).toEqual([...HTTPSIG_COMPONENTS.post]);
    const r = await verify(m);
    expect(r.ok).toBe(true);
  });

  it('detects tampering of any covered component, the body, the target URI or the signature', async () => {
    const m = signed(post());
    expect(await verify({ ...m, headers: { ...m.headers, 'X-Purpose': 'loan_evaluation' } })).toMatchObject({ ok: false, code: 'signature_invalid', reason: 'bad_signature' });
    expect(await verify({ ...m, targetUri: 'https://evil.example/v0/loans/BCA-L-000981/repayments' })).toMatchObject({ ok: false, reason: 'bad_signature' });
    expect(await verify({ ...m, method: 'GET' })).toMatchObject({ ok: false, reason: 'bad_signature' });
    expect(await verify(m, { body: Buffer.from('{"hello": "World"}') })).toMatchObject({ ok: false, reason: 'content_digest_mismatch' });
    const sig = m.headers.Signature as string;
    const flipped = sig.replace(/:(.)/, (_x, c: string) => `:${c === 'A' ? 'B' : 'A'}`);
    expect(await verify({ ...m, headers: { ...m.headers, Signature: flipped } })).toMatchObject({ ok: false, reason: 'bad_signature' });
  });

  it('rejects stale signatures, replayed nonces, unknown keys and missing components in the §8.5 order', async () => {
    expect(await verify(signed(post(), created - 301))).toMatchObject({ ok: false, code: 'signature_expired' });
    expect(await verify(signed(post(), created + 300))).toMatchObject({ ok: true });
    const seen = new Set<string>();
    const consumeNonce = async (_k: string, n: string) => { if (seen.has(n)) return false; seen.add(n); return true; };
    const m = signed(post());
    expect(await verify(m, { consumeNonce })).toMatchObject({ ok: true });
    expect(await verify(m, { consumeNonce })).toMatchObject({ ok: false, code: 'replay_detected' });
    expect(await verify(m, { resolveKey: () => null })).toMatchObject({ ok: false, reason: 'unknown_key' });
    const getOnly = signHttpMessage(post(), { components: HTTPSIG_COMPONENTS.get, keyId: 'bancoa-req-2026', privateKey: lender.privateKey, created });
    const weak = { ...post(), headers: { ...post().headers, 'Signature-Input': getOnly['signature-input'], Signature: getOnly.signature } };
    expect(await verify(weak)).toMatchObject({ ok: false, reason: 'component_missing:content-digest' });
    expect(await verify(post())).toMatchObject({ ok: false, reason: 'missing_or_malformed' });
  });
});

describe('detached JWS, RFC 7797 (§9.9)', () => {
  const k = generateEd25519();
  const csv = Buffer.from('loan_id,period,status,days_late\nBCA-L-000981,2026-10,on_time,\n');
  it('signs with the exact header and verifies against the CSV bytes', async () => {
    const jws = signDetachedJws(csv, { kid: 'bancoa-rep-2026', privateKey: k.privateKey });
    const [h, mid, s] = jws.split('.');
    expect(mid).toBe('');
    expect(Buffer.from(h as string, 'base64url').toString()).toBe('{"alg":"EdDSA","kid":"bancoa-rep-2026","b64":false,"crit":["b64"]}');
    expect(Buffer.from(s as string, 'base64url')).toHaveLength(64);
    expect(await verifyDetachedJws(jws, csv, () => k.publicKey)).toEqual({ ok: true, kid: 'bancoa-rep-2026' });
  });

  it('fails on a changed payload, unknown kid, wrong header or attached form', async () => {
    const jws = signDetachedJws(csv, { kid: 'bancoa-rep-2026', privateKey: k.privateKey });
    expect(await verifyDetachedJws(jws, Buffer.from(csv.toString().replace('on_time', 'late')), () => k.publicKey)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(await verifyDetachedJws(jws, csv, () => null)).toEqual({ ok: false, reason: 'unknown_key' });
    expect(await verifyDetachedJws(jws, csv, () => generateEd25519().publicKey)).toEqual({ ok: false, reason: 'bad_signature' });
    const h = Buffer.from(JSON.stringify({ alg: 'EdDSA', kid: 'bancoa-rep-2026', b64: true })).toString('base64url');
    expect(await verifyDetachedJws(`${h}..${jws.split('.')[2]}`, csv, () => k.publicKey)).toEqual({ ok: false, reason: 'header' });
    expect(await verifyDetachedJws(jws.replace('..', `.${csv.toString('base64url')}.`), csv, () => k.publicKey)).toEqual({ ok: false, reason: 'malformed' });
  });
});

describe('HKDF and day keys (§5.4)', () => {
  it('RFC 5869 test case 1', () => {
    const okm = hkdf(hex('0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b'), hex('000102030405060708090a0b0c'), hex('f0f1f2f3f4f5f6f7f8f9'), 42);
    expect(okm.toString('hex')).toBe('3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865');
  });

  it('day keys differ per day and are stable within a day', () => {
    const root = Buffer.alloc(32, 7);
    expect(dayKey(root, '2026-10-12').equals(dayKey(root, '2026-10-12'))).toBe(true);
    expect(dayKey(root, '2026-10-12').equals(dayKey(root, '2026-10-13'))).toBe(false);
    expect(dayKey(root, '2026-10-12')).toHaveLength(32);
    expect(dayKey(root, '2026-10-12').equals(hkdf(root, Buffer.alloc(0), 'ip|2026-10-12', 32))).toBe(true);
    expect(() => dayKey(root, '12/10/2026')).toThrow();
  });
});
