// HTTP Message Signatures, RFC 9421 subset with Ed25519 (§8.5), plus Content-Digest (RFC 9530).
// Used by the API gateway (lender requests), the webhook dispatcher and the lender CLI / mock receiver.
import { randomBytes, type KeyObject } from 'node:crypto';
import { ed25519Sign, ed25519Verify } from './ed25519.ts';
import { safeEqual, sha256 } from './hash.ts';

/** Covered components (§8.5). */
export const HTTPSIG_COMPONENTS = {
  get: ['@method', '@target-uri', 'authorization', 'x-purpose', 'x-application-ref'],
  post: ['@method', '@target-uri', 'authorization', 'x-purpose', 'x-application-ref', 'content-digest', 'idempotency-key'],
  webhook: ['@method', '@target-uri', 'content-digest', 'content-type', 'x-perfilalto-event-id'],
} as const;

export const SIGNATURE_LABEL = 'sig1';
export const MAX_CLOCK_SKEW_SEC = 300;

/** A request as the signer/verifier sees it. Header names are matched case-insensitively. */
export interface HttpMessage {
  method: string;
  /** Full target URI built from the configured public base URL, never from the Host header (§8.5). */
  targetUri: string;
  headers: Readonly<Record<string, string | undefined>>;
}
export interface SignatureParams { created: number; keyid: string; alg: 'ed25519'; nonce: string }

/** `sha-256=:<base64 SHA-256 of body>:` */
export function contentDigest(body: Uint8Array): string {
  return `sha-256=:${sha256(body).toString('base64')}:`;
}

function header(msg: HttpMessage, name: string): string | undefined {
  const want = name.toLowerCase();
  for (const [k, val] of Object.entries(msg.headers)) if (k.toLowerCase() === want && val !== undefined) return val;
  return undefined;
}

/** Component value; absent optional headers sign as "-" (§8.5). */
export function componentValue(msg: HttpMessage, name: string): string {
  if (name === '@method') return msg.method.toUpperCase();
  if (name === '@target-uri') return msg.targetUri;
  if (name.startsWith('@')) throw new RangeError(`unsupported derived component ${name}`);
  const v = header(msg, name);
  if (v === undefined) return '-';
  const t = v.trim().replace(/[\r\n]+/g, ' ');
  return t === '' ? '-' : t;
}

const quote = (s: string): string => {
  if (!/^[\x20-\x7e]*$/.test(s) || s.includes('"') || s.includes('\\')) throw new RangeError('sf-string must be printable ASCII without quotes');
  return `"${s}"`;
};

/** Serialized signature parameters (the `@signature-params` value and the Signature-Input member value). */
export function serializeSignatureParams(components: readonly string[], p: SignatureParams): string {
  return `(${components.map(quote).join(' ')});created=${p.created};keyid=${quote(p.keyid)};alg=${quote(p.alg)};nonce=${quote(p.nonce)}`;
}

/** The exact LF-separated signature base (§8.5). */
export function signatureBase(msg: HttpMessage, components: readonly string[], paramsValue: string): string {
  const lines = components.map((c) => `"${c}": ${componentValue(msg, c)}`);
  lines.push(`"@signature-params": ${paramsValue}`);
  return lines.join('\n');
}

export interface SignOptions {
  components: readonly string[];
  keyId: string;
  privateKey: KeyObject;
  /** Unix seconds. */
  created: number;
  /** 16 random bytes, base64url (default: fresh). */
  nonce?: string;
}

/** Returns the `Signature-Input` and `Signature` header values (label sig1). */
export function signHttpMessage(msg: HttpMessage, o: SignOptions): { 'signature-input': string; signature: string } {
  const params: SignatureParams = { created: o.created, keyid: o.keyId, alg: 'ed25519', nonce: o.nonce ?? randomBytes(16).toString('base64url') };
  const value = serializeSignatureParams(o.components, params);
  const sig = ed25519Sign(o.privateKey, Buffer.from(signatureBase(msg, o.components, value), 'utf8'));
  return { 'signature-input': `${SIGNATURE_LABEL}=${value}`, signature: `${SIGNATURE_LABEL}=:${sig.toString('base64')}:` };
}

export interface ParsedSignature { label: string; components: string[]; params: SignatureParams; paramsValue: string; signature: Buffer }

/** Parses the sig1 member of Signature-Input / Signature. Returns null on any syntax problem. */
export function parseSignatureHeaders(signatureInput: string | undefined, signature: string | undefined): ParsedSignature | null {
  if (!signatureInput || !signature) return null;
  const mi = /^\s*([a-z][a-z0-9_-]*)=(\((?:"[^"\\]*"(?: "[^"\\]*")*)?\)(?:;[a-z][a-z0-9_-]*=(?:\d{1,15}|"[^"\\]*"))*)\s*$/.exec(signatureInput);
  const ms = /^\s*([a-z][a-z0-9_-]*)=:([A-Za-z0-9+/]+={0,2}):\s*$/.exec(signature);
  if (!mi || !ms || mi[1] !== ms[1]) return null;
  const paramsValue = mi[2] as string;
  const close = paramsValue.indexOf(')');
  const inner = paramsValue.slice(1, close);
  const components = inner === '' ? [] : inner.split(' ').map((q) => q.slice(1, -1));
  const params: Record<string, string | number> = {};
  for (const m of paramsValue.slice(close + 1).matchAll(/;([a-z][a-z0-9_-]*)=(\d{1,15}|"[^"\\]*")/g)) {
    const key = m[1] as string;
    if (key in params) return null;                                             // duplicate parameter
    const raw = m[2] as string;
    params[key] = raw.startsWith('"') ? raw.slice(1, -1) : Number(raw);
  }
  const { created, keyid, alg, nonce } = params;
  if (typeof created !== 'number' || typeof keyid !== 'string' || typeof nonce !== 'string' || alg !== 'ed25519') return null;
  if (new Set(components).size !== components.length) return null;
  return { label: mi[1] as string, components, params: { created, keyid, alg, nonce }, paramsValue, signature: Buffer.from(ms[2] as string, 'base64') };
}

export type HttpSigFailure = 'signature_invalid' | 'signature_expired' | 'replay_detected';
export type HttpSigResult =
  | { ok: true; keyId: string; nonce: string; created: number }
  | { ok: false; code: HttpSigFailure; reason: string };

export interface VerifyOptions {
  required: readonly string[];
  now: Date;
  maxSkewSec?: number;
  /** Step 3: true when the nonce was unused for this key's client in the last 15 min (and records it). */
  consumeNonce?: (keyId: string, nonce: string) => Promise<boolean>;
  /** Step 4: the active key for `keyid` of THIS client, or null. */
  resolveKey: (keyId: string) => Promise<KeyObject | null> | KeyObject | null;
  /** Raw body when the message has one; checked against Content-Digest (step 6). */
  body?: Uint8Array;
}

/** Verification in the §8.5 order: components → created → nonce → keyid → signature → Content-Digest. */
export async function verifyHttpMessage(msg: HttpMessage, o: VerifyOptions): Promise<HttpSigResult> {
  const parsed = parseSignatureHeaders(header(msg, 'signature-input'), header(msg, 'signature'));
  if (!parsed) return { ok: false, code: 'signature_invalid', reason: 'missing_or_malformed' };
  for (const c of o.required) if (!parsed.components.includes(c)) return { ok: false, code: 'signature_invalid', reason: `component_missing:${c}` };
  const skew = Math.abs(Math.floor(o.now.getTime() / 1000) - parsed.params.created);
  if (skew > (o.maxSkewSec ?? MAX_CLOCK_SKEW_SEC)) return { ok: false, code: 'signature_expired', reason: 'created_out_of_window' };
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(parsed.params.nonce)) return { ok: false, code: 'signature_invalid', reason: 'bad_nonce' };
  if (o.consumeNonce && !(await o.consumeNonce(parsed.params.keyid, parsed.params.nonce))) return { ok: false, code: 'replay_detected', reason: 'nonce_reused' };
  const key = await o.resolveKey(parsed.params.keyid);
  if (!key) return { ok: false, code: 'signature_invalid', reason: 'unknown_key' };
  const base = Buffer.from(signatureBase(msg, parsed.components, parsed.paramsValue), 'utf8');
  if (!ed25519Verify(key, base, parsed.signature)) return { ok: false, code: 'signature_invalid', reason: 'bad_signature' };
  if (o.body !== undefined || parsed.components.includes('content-digest')) {
    const got = header(msg, 'content-digest');
    const want = contentDigest(o.body ?? new Uint8Array());
    if (!got || !safeEqual(Buffer.from(got.trim()), Buffer.from(want))) return { ok: false, code: 'signature_invalid', reason: 'content_digest_mismatch' };
  }
  return { ok: true, keyId: parsed.params.keyid, nonce: parsed.params.nonce, created: parsed.params.created };
}
