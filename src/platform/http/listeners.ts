// Listeners (§3.1, §5.10, §19.8): web, partner, console (127.0.0.1 only), api (HTTPS + mTLS always) and devtools
// (127.0.0.1, LAUNCH_MODE=dev only). TLS ≥ 1.2 with AEAD suites only (TLS 1.3 negotiated by default); the api
// listener requests a client certificate and rejects missing, unknown-CA and invalid ones in the TLS handshake.
// Slow-loris limits: headersTimeout 10 s, requestTimeout 60 s (web: 120 s, upload chunks).
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import type { Hono } from 'hono';
import { getRequestListener } from '@hono/node-server';
import type { AppEnv, AppKind } from '../../contracts/http.ts';

/** §5.10 cipher list (TLS 1.3 suites + ECDHE AES-GCM for TLS 1.2). */
export const TLS_CIPHERS = 'TLS_AES_128_GCM_SHA256:TLS_AES_256_GCM_SHA384:TLS_CHACHA20_POLY1305_SHA256:ECDHE-ECDSA-AES128-GCM-SHA256:ECDHE-RSA-AES128-GCM-SHA256:ECDHE-ECDSA-AES256-GCM-SHA384:ECDHE-RSA-AES256-GCM-SHA384';
export const TLS_MIN_VERSION = 'TLSv1.2' as const;

export interface ServerTls { key: string; cert: string }

export interface ListenerSpec {
  kind: AppKind;
  app: Pick<Hono<AppEnv>, 'fetch'>;
  host: string;
  /** 0 = any free port (tests). */
  port: number;
  /** Server certificate (required for api; for web listeners when HTTPS). */
  tls?: ServerTls;
  /** api: the lender CA bundle that client certificates must chain to. */
  clientCa?: readonly string[];
  /** Ask for (but do not require) a client certificate: partner with PARTNER_REQUIRE_DEVICE_CERT (§9.11). */
  requestClientCert?: boolean;
  launchMode: 'dev' | 'staging' | 'pilot';
}

export interface RunningListener {
  kind: AppKind;
  /** 'redirect': the plain-HTTP listener of staging/pilot that only redirects to the HTTPS web origin (§5.10). */
  role?: 'redirect';
  server: http.Server | https.Server;
  /** Actual origin (scheme://host:port). */
  origin: string;
  port: number;
  close(): Promise<void>;
}

export class ListenerConfigError extends Error {
  constructor(message: string) { super(message); this.name = 'ListenerConfigError'; }
}

/** TLS server options of §5.10. */
export function tlsServerOptions(spec: Pick<ListenerSpec, 'tls' | 'clientCa' | 'requestClientCert' | 'kind'>): https.ServerOptions {
  if (!spec.tls) throw new ListenerConfigError(`${spec.kind}: TLS listener without a certificate`);
  const o: https.ServerOptions = {
    key: spec.tls.key, cert: spec.tls.cert, minVersion: TLS_MIN_VERSION, ciphers: TLS_CIPHERS, honorCipherOrder: true,
  };
  if (spec.kind === 'api') {
    if (!spec.clientCa || spec.clientCa.length === 0) throw new ListenerConfigError('api: mTLS needs the lender CA bundle');
    Object.assign(o, { requestCert: true, rejectUnauthorized: true, ca: [...spec.clientCa] });
  } else if (spec.requestClientCert && spec.clientCa?.length) {
    Object.assign(o, { requestCert: true, rejectUnauthorized: false, ca: [...spec.clientCa] });
  }
  return o;
}

export async function startListener(spec: ListenerSpec): Promise<RunningListener> {
  if (spec.kind === 'devtools' && spec.launchMode !== 'dev') throw new ListenerConfigError('devtools listens only when LAUNCH_MODE=dev (§3.1)');
  if ((spec.kind === 'console' || spec.kind === 'devtools') && spec.host !== '127.0.0.1' && spec.host !== '::1') {
    throw new ListenerConfigError(`${spec.kind} binds to 127.0.0.1 only (§3.1)`);
  }
  const handler = getRequestListener(spec.app.fetch as Parameters<typeof getRequestListener>[0]);
  const secure = spec.kind === 'api' || spec.tls !== undefined;
  if (spec.kind === 'api' && !spec.tls) throw new ListenerConfigError('api listener is HTTPS + mTLS always (§3.1)');
  const server = secure ? https.createServer(tlsServerOptions(spec), handler) : http.createServer(handler);
  server.headersTimeout = 10_000;
  server.requestTimeout = spec.kind === 'web' ? 120_000 : 60_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(spec.port, spec.host, () => { server.off('error', reject); resolve(); });
  });
  const addr = server.address() as AddressInfo;
  const hostForUrl = spec.host === '0.0.0.0' || spec.host === '127.0.0.1' || spec.host === '::' ? 'localhost' : spec.host;
  return {
    kind: spec.kind, server, port: addr.port, origin: `${secure ? 'https' : 'http'}://${hostForUrl}:${addr.port}`,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}

/**
 * HTTP → HTTPS for the web listener in staging/pilot (§5.10 "HTTP :80 only redirects"): GET/HEAD get a 301 to the
 * configured HTTPS web origin with the same path and query (never the request's Host: no open redirect); any other
 * method gets 400 without reading the body, so a form never travels on to HTTPS after leaking over HTTP.
 */
export async function startRedirectListener(o: { host: string; port: number; target: () => string }): Promise<RunningListener> {
  const server = http.createServer((req, res) => {
    const url = req.url && req.url.startsWith('/') && !req.url.startsWith('//') ? req.url : '/';
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' });
      res.end('Usa https.');
      req.destroy();
      return;
    }
    res.writeHead(301, { location: `${o.target()}${url}`, 'cache-control': 'no-store', 'content-length': '0', connection: 'close' });
    res.end();
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 10_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, o.host, () => { server.off('error', reject); resolve(); });
  });
  const addr = server.address() as AddressInfo;
  return {
    kind: 'web', role: 'redirect', server, port: addr.port, origin: `http://localhost:${addr.port}`,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}
