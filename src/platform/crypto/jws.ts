// Detached JWS with unencoded payload (RFC 7515 + RFC 7797), EdDSA only (§9.9):
// header {"alg":"EdDSA","kid":"…","b64":false,"crit":["b64"]}; signing input = ASCII(b64url(header)) ‖ "." ‖ payload bytes;
// compact form `header..signature`.
import type { KeyObject } from 'node:crypto';
import { ed25519Sign, ed25519Verify } from './ed25519.ts';

export function jwsSigningInput(protectedB64: string, payload: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from(`${protectedB64}.`, 'ascii'), Buffer.from(payload)]);
}

export function signDetachedJws(payload: Uint8Array, o: { kid: string; privateKey: KeyObject }): string {
  const header = { alg: 'EdDSA', kid: o.kid, b64: false, crit: ['b64'] };
  const h = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
  const sig = ed25519Sign(o.privateKey, jwsSigningInput(h, payload));
  return `${h}..${sig.toString('base64url')}`;
}

export type JwsVerifyResult = { ok: true; kid: string } | { ok: false; reason: 'malformed' | 'header' | 'unknown_key' | 'bad_signature' };

/** Verifies a detached compact JWS over `payload`; `resolveKey(kid)` returns the active public key or null. */
export async function verifyDetachedJws(
  jws: string, payload: Uint8Array, resolveKey: (kid: string) => KeyObject | null | Promise<KeyObject | null>,
): Promise<JwsVerifyResult> {
  const parts = jws.trim().split('.');
  if (parts.length !== 3 || parts[1] !== '' || !/^[A-Za-z0-9_-]+$/.test(parts[0] ?? '') || !/^[A-Za-z0-9_-]+$/.test(parts[2] ?? '')) {
    return { ok: false, reason: 'malformed' };
  }
  const [h, , s] = parts as [string, string, string];
  let header: Record<string, unknown>;
  try { header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8')) as Record<string, unknown>; } catch { return { ok: false, reason: 'malformed' }; }
  const crit = header.crit;
  if (header.alg !== 'EdDSA' || header.b64 !== false || !Array.isArray(crit) || crit.length !== 1 || crit[0] !== 'b64'
    || typeof header.kid !== 'string' || header.kid.length === 0 || header.kid.length > 128) {
    return { ok: false, reason: 'header' };
  }
  const key = await resolveKey(header.kid);
  if (!key) return { ok: false, reason: 'unknown_key' };
  const ok = ed25519Verify(key, jwsSigningInput(h, payload), Buffer.from(s, 'base64url'));
  return ok ? { ok: true, kid: header.kid } : { ok: false, reason: 'bad_signature' };
}
