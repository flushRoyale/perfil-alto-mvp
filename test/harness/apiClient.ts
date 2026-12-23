// Lender API client for tests (§21.1 `t.apiClient`): mTLS client certificate (in-process: a fake TLS socket that
// presents the certificate's DER; over the network: node:https with the key and certificate), RFC 9421 signing
// with an Ed25519 request key, x-fapi-interaction-id, Content-Digest and Idempotency-Key, on the test clock.
import { randomUUID, X509Certificate, type KeyObject } from 'node:crypto';
import type { Hono } from 'hono';
import type { AppEnv } from '../../src/contracts/http.ts';
import type { Clock } from '../../src/contracts/platform.ts';
import { contentDigest, HTTPSIG_COMPONENTS, signHttpMessage } from '../../src/platform/crypto/httpsig.ts';
import type { IssuedCert } from '../../src/platform/security/pki.ts';
import { socketEnv } from './http.ts';
import { tlsRequest } from './tls.ts';
import { generateKeyPairSync } from 'node:crypto';
import { PERSONAS } from '../../src/contracts/personas.ts';
import type { PlatformDb } from '../../src/platform/db/index.ts';
import { certThumbprintS256 } from '../../src/platform/security/pki.ts';
import { adminSql } from './db.ts';

export interface ApiResponse { status: number; headers: Record<string, string>; text: string; json: Record<string, unknown> }

export interface ApiRequest {
  method: 'GET' | 'POST';
  path: string;
  token?: string;
  purpose?: string;
  applicationRef?: string;
  body?: unknown;
  /** Raw form body (the token endpoint). */
  form?: Record<string, string>;
  idempotencyKey?: string | null;
  /** false: no signature headers. */
  sign?: boolean;
  nonce?: string;
  /** Unix seconds; default the test clock. */
  created?: number;
  interactionId?: string | null;
  headers?: Record<string, string>;
  /** Mutates headers after signing (tamper tests). */
  tamper?: (h: Record<string, string>) => void;
}

export interface ApiClientOptions {
  clock: Clock;
  /** Public base URL the server builds @target-uri from (config origins.api). */
  baseUrl: string;
  /** Client certificate presented in the TLS handshake (null: none). */
  cert: IssuedCert | null;
  signingKey?: { keyId: string; privateKey: KeyObject };
  /** In-process (app.request + fake TLS socket) or a real mTLS listener. */
  transport: { app: Pick<Hono<AppEnv>, 'request'>; remoteAddress?: string } | { listenerOrigin: string; ca: readonly string[] };
}

export class TestApiClient {
  constructor(readonly o: ApiClientOptions) {}

  async request(r: ApiRequest): Promise<ApiResponse> {
    const url = new URL(r.path, this.o.baseUrl);
    const headers: Record<string, string> = { host: url.host, accept: 'application/json' };
    if (r.interactionId !== null) headers['x-fapi-interaction-id'] = r.interactionId ?? randomUUID();
    if (r.token) headers.authorization = `Bearer ${r.token}`;
    if (r.purpose) headers['x-purpose'] = r.purpose;
    if (r.applicationRef) headers['x-application-ref'] = r.applicationRef;
    let body: Buffer | undefined;
    if (r.form) {
      body = Buffer.from(new URLSearchParams(r.form).toString());
      headers['content-type'] = 'application/x-www-form-urlencoded';
    } else if (r.body !== undefined) {
      body = Buffer.from(JSON.stringify(r.body));
      headers['content-type'] = 'application/json';
    }
    if (r.method === 'POST' && !r.form) {
      headers['content-digest'] = contentDigest(body ?? Buffer.alloc(0));
      if (r.idempotencyKey !== null) headers['idempotency-key'] = r.idempotencyKey ?? randomUUID();
    }
    Object.assign(headers, r.headers ?? {});
    if (r.sign !== false && this.o.signingKey && !r.form) {
      const sig = signHttpMessage({ method: r.method, targetUri: url.toString(), headers }, {
        components: r.method === 'POST' ? HTTPSIG_COMPONENTS.post : HTTPSIG_COMPONENTS.get, keyId: this.o.signingKey.keyId,
        privateKey: this.o.signingKey.privateKey, created: r.created ?? Math.floor(this.o.clock.now().getTime() / 1000), ...(r.nonce ? { nonce: r.nonce } : {}),
      });
      headers['signature-input'] = sig['signature-input'];
      headers.signature = sig.signature;
    }
    r.tamper?.(headers);
    const t = this.o.transport;
    if ('app' in t) {
      const der = this.o.cert ? new X509Certificate(this.o.cert.certPem).raw : null;
      const res = await t.app.request(url.toString(), { method: r.method, headers, ...(body ? { body } : {}) }, socketEnv({
        remoteAddress: t.remoteAddress ?? '127.0.0.1', encrypted: true, authorized: true,
        getPeerCertificate: () => (der ? { raw: der } : {}), getProtocol: () => 'TLSv1.3',
      }));
      const text = await res.text();
      const h: Record<string, string> = {};
      res.headers.forEach((v, k) => { h[k] = v; });
      return { status: res.status, headers: h, text, json: safeJson(text) };
    }
    const res = await tlsRequest({ url: `${t.listenerOrigin}${url.pathname}${url.search}`, method: r.method, headers, ...(body ? { body } : {}), ca: t.ca,
      ...(this.o.cert ? { cert: this.o.cert } : {}) });
    const h: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') h[k] = v;
    return { status: res.status, headers: h, text: res.body, json: safeJson(res.body) };
  }

  /** POST /oauth/token for a consent (or a reporting token when consentId is null). */
  async token(consentId: string | null, o: { scope?: string; clientId?: string } = {}): Promise<ApiResponse> {
    return this.request({ method: 'POST', path: '/oauth/token', form: {
      grant_type: 'client_credentials', client_id: o.clientId ?? 'bancoa-pilot',
      authorization_details: JSON.stringify([consentId ? { type: 'perfilalto_consent', consent_id: consentId } : { type: 'perfilalto_reporting' }]),
      ...(o.scope ? { scope: o.scope } : {}),
    } });
  }
}

function safeJson(t: string): Record<string, unknown> {
  try { return JSON.parse(t) as Record<string, unknown>; } catch { return {}; }
}

// ── control-plane seed of the Banco A API client (as tools/seed.ts does) ─────────────────────────

export interface SeededApiClient { apiClientId: string; clientId: string; x5t: string; keyId: string; privateKey: KeyObject; reportKeyId: string; reportPrivateKey: KeyObject }

/** Inserts the Banco A org (if missing), the bancoa-pilot client, its active cert and its request/report signing keys. */
export async function seedBancoAApiClient(ctl: PlatformDb, cert: IssuedCert, o: { allowedCidrs?: string[]; apiClientId?: string; clientId?: string; requestKeyId?: string } = {}): Promise<SeededApiClient> {
  const B = PERSONAS.orgs.bancoa;
  const c = PERSONAS.apiClients.bancoaPilot;
  await adminSql(ctl, `INSERT INTO orgs (id, kind, code, display_name) VALUES ($1, 'lender', $2, $3) ON CONFLICT DO NOTHING`, [B.id, B.code, B.displayName]);
  const apiClientId = o.apiClientId ?? '0192e0c1-0000-7000-8000-000000000001';
  const clientId = o.clientId ?? c.clientId;
  await adminSql(ctl, `INSERT INTO api_clients (id, org_id, client_id, plane, status, allowed_cidrs, webhook_url, webhook_enabled) VALUES ($1, $2, $3, 'BO-B', 'active', $4, $5, true)`,
    [apiClientId, B.id, clientId, o.allowedCidrs ?? [...c.allowedCidrs], c.webhookUrl]);
  const x509 = new X509Certificate(cert.certPem);
  const x5t = certThumbprintS256(cert.certPem);
  await adminSql(ctl, `INSERT INTO api_client_certs (id, api_client_id, x5t_s256, subject_dn, issuer_dn, serial_hex, not_before, not_after, status)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'active')`, [randomUUID(), apiClientId, x5t, x509.subject, x509.issuer, x509.serialNumber, new Date(x509.validFrom), new Date(x509.validTo)]);
  const req = generateKeyPairSync('ed25519');
  const rep = generateKeyPairSync('ed25519');
  const keyId = o.requestKeyId ?? c.requestKeyId;
  await adminSql(ctl, `INSERT INTO api_client_keys (id, api_client_id, kid, alg, public_key_pem, usage, status) VALUES ($1, $2, $3, 'ed25519', $4, 'request_signing', 'active'),
    ($5, $2, $6, 'ed25519', $7, 'report_signing', 'active')`,
    [randomUUID(), apiClientId, keyId, req.publicKey.export({ type: 'spki', format: 'pem' }), randomUUID(), `${keyId}-rep`, rep.publicKey.export({ type: 'spki', format: 'pem' })]);
  return { apiClientId, clientId, x5t, keyId, privateKey: req.privateKey, reportKeyId: `${keyId}-rep`, reportPrivateKey: rep.privateKey };
}
