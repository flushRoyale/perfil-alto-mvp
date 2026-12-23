// Request-scoped helpers that are not AppEnv variables (the contract's AppEnv is frozen): the socket view of the
// connection (peer address, TLS client certificate) and the validated route input.
import type { Context } from 'hono';
import type { TLSSocket } from 'node:tls';
import type { AppEnv } from '../../contracts/http.ts';

/** What the listener knows about the connection. Tests built on app.request() pass `{ incoming: { socket } }` as env. */
export interface ConnInfo {
  remoteAddress: string | undefined;
  encrypted: boolean;
  /** DER of the TLS client certificate (api listener: mTLS), when one was presented and verified by the TLS stack. */
  peerCertificateDer: Buffer | null;
  tlsProtocol: string | null;
}

interface MaybeSocket {
  remoteAddress?: string;
  encrypted?: boolean;
  authorized?: boolean;
  getPeerCertificate?: (detailed?: boolean) => { raw?: Buffer } | null;
  getProtocol?: () => string | null;
}

/** Connection facts from @hono/node-server's env ({ incoming, outgoing }); empty when served without a socket. */
export function connInfo(c: Context<AppEnv>): ConnInfo {
  const env = c.env as { incoming?: { socket?: MaybeSocket } } | undefined;
  const s = env?.incoming?.socket;
  if (!s) return { remoteAddress: undefined, encrypted: false, peerCertificateDer: null, tlsProtocol: null };
  let der: Buffer | null = null;
  if (s.encrypted && typeof s.getPeerCertificate === 'function' && (s as Partial<TLSSocket>).authorized !== false) {
    const cert = s.getPeerCertificate(false);
    if (cert && cert.raw && cert.raw.length > 0) der = Buffer.from(cert.raw);
  }
  return {
    remoteAddress: s.remoteAddress,
    encrypted: Boolean(s.encrypted),
    peerCertificateDer: der,
    tlsProtocol: typeof s.getProtocol === 'function' ? s.getProtocol() : null,
  };
}

/** The route input after the route's `v.*` schemas ran (params, query, body); platform fields are stripped. */
export interface ValidatedInput { params: Record<string, unknown>; query: Record<string, unknown>; body: unknown }
const VALIDATED = new WeakMap<object, ValidatedInput>();

export function setValidated(c: Context<AppEnv>, v: ValidatedInput): void { VALIDATED.set(c, v); }

/** Validated input of this request (empty objects when the route declared no schema). */
export function validated<B = unknown>(c: Context<AppEnv>): { params: Record<string, unknown>; query: Record<string, unknown>; body: B } {
  return (VALIDATED.get(c) ?? { params: {}, query: {}, body: undefined }) as { params: Record<string, unknown>; query: Record<string, unknown>; body: B };
}

/** Per-request scratch values for the platform (never borrower data): e.g. the pre-auth flow token. */
const SCRATCH = new WeakMap<object, Map<string, unknown>>();
export function scratch<T>(c: Context<AppEnv>, key: string, init?: () => T): T | undefined {
  let m = SCRATCH.get(c);
  if (!m) { m = new Map(); SCRATCH.set(c, m); }
  if (!m.has(key) && init) m.set(key, init());
  return m.get(key) as T | undefined;
}
export function setScratch(c: Context<AppEnv>, key: string, value: unknown): void {
  let m = SCRATCH.get(c);
  if (!m) { m = new Map(); SCRATCH.set(c, m); }
  m.set(key, value);
}
