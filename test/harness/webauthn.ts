// Software WebAuthn authenticator (§21.1): ES256 key pairs from node:crypto, attestation 'none', user-verified flag,
// a signature counter, discoverable credentials (userHandle). `{ uv: false }` produces assertions the server must
// reject. Plus a tiny CBOR encoder (maps with integer/text keys, byte/text strings, integers, arrays).
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';

// ── CBOR (RFC 8949) subset ────────────────────────────────────────────────────────────────────────
type Cbor = number | string | Uint8Array | Cbor[] | Map<number | string, Cbor>;

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 0x100) return Buffer.from([(major << 5) | 24, n]);
  if (n < 0x10000) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b; }
  const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(n, 1); return b;
}

export function cborEncode(v: Cbor): Buffer {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') { const b = Buffer.from(v, 'utf8'); return Buffer.concat([head(3, b.length), b]); }
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), Buffer.from(v)]);
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cborEncode)]);
  const parts: Buffer[] = [head(5, v.size)];
  for (const [k, x] of v) parts.push(cborEncode(k), cborEncode(x));
  return Buffer.concat(parts);
}

const b64u = (b: Uint8Array): string => Buffer.from(b).toString('base64url');
const sha = (b: Uint8Array | string): Buffer => createHash('sha256').update(b).digest();

interface StoredCredential { id: Buffer; rpId: string; userHandle: Buffer; privateKey: KeyObject; counter: number }

export interface CreationOptionsJSON { challenge: string; rp: { id?: string; name: string }; user: { id: string; name: string; displayName: string } }
export interface RequestOptionsJSON { challenge: string; rpId?: string; allowCredentials?: { id: string }[] }

/** One user's authenticator (a phone or a security key). */
export class SoftwareAuthenticator {
  readonly credentials: StoredCredential[] = [];

  /** navigator.credentials.create() → RegistrationResponseJSON (attestation 'none'). */
  createCredential(options: CreationOptionsJSON, origin: string, o: { uv?: boolean } = {}): Record<string, unknown> {
    const rpId = options.rp.id ?? new URL(origin).hostname;
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    const cose = cborEncode(new Map<number, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x, 'base64url')], [-3, Buffer.from(jwk.y, 'base64url')]]));
    const id = randomBytes(16);
    const flags = 0x01 | (o.uv === false ? 0 : 0x04) | 0x40;
    const counter = Buffer.alloc(4);
    const idLen = Buffer.alloc(2); idLen.writeUInt16BE(id.length);
    const authData = Buffer.concat([sha(rpId), Buffer.from([flags]), counter, Buffer.alloc(16), idLen, id, cose]);
    const attestationObject = cborEncode(new Map<string, Cbor>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin, crossOrigin: false }));
    this.credentials.push({ id, rpId, userHandle: Buffer.from(options.user.id, 'base64url'), privateKey, counter: 0 });
    return {
      id: b64u(id), rawId: b64u(id), type: 'public-key', authenticatorAttachment: 'platform', clientExtensionResults: {},
      response: { clientDataJSON: b64u(clientDataJSON), attestationObject: b64u(attestationObject), transports: ['internal'] },
    };
  }

  /** navigator.credentials.get() → AuthenticationResponseJSON (discoverable: the first credential of the RP). */
  getAssertion(options: RequestOptionsJSON, origin: string, o: { uv?: boolean; credentialId?: Buffer; counterDelta?: number } = {}): Record<string, unknown> {
    const rpId = options.rpId ?? new URL(origin).hostname;
    const allowed = new Set((options.allowCredentials ?? []).map((x) => x.id));
    const cred = this.credentials.find((x) => x.rpId === rpId && (!o.credentialId || x.id.equals(o.credentialId)) && (allowed.size === 0 || allowed.has(b64u(x.id))));
    if (!cred) throw new Error('no credential for this RP');
    cred.counter += o.counterDelta ?? 1;
    const counter = Buffer.alloc(4); counter.writeUInt32BE(cred.counter);
    const authData = Buffer.concat([sha(rpId), Buffer.from([0x01 | (o.uv === false ? 0 : 0x04)]), counter]);
    const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin, crossOrigin: false }));
    const signature = sign('sha256', Buffer.concat([authData, sha(clientDataJSON)]), cred.privateKey);
    return {
      id: b64u(cred.id), rawId: b64u(cred.id), type: 'public-key', authenticatorAttachment: 'platform', clientExtensionResults: {},
      response: { clientDataJSON: b64u(clientDataJSON), authenticatorData: b64u(authData), signature: b64u(signature), userHandle: b64u(cred.userHandle) },
    };
  }
}

/** Reads the JSON of a `data-options` attribute from rendered HTML (Hono escapes it). */
export function optionsFromHtml<T>(html: string): T {
  const m = /data-options="([^"]*)"/.exec(html);
  if (!m) throw new Error('no data-options in page');
  const raw = (m[1] as string).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return JSON.parse(raw) as T;
}

/** A hidden input's value from rendered HTML. */
export function hiddenValue(html: string, name: string): string {
  const m = new RegExp(`name="${name}" value="([^"]*)"`).exec(html) ?? new RegExp(`value="([^"]*)" name="${name}"`).exec(html);
  if (!m) throw new Error(`no hidden ${name}`);
  return m[1] as string;
}
