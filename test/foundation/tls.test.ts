// §5.10 TLS (NN-2 foundation part): TLS 1.3 negotiated, TLS 1.1 refused on every HTTPS listener, the api listener
// requires a client certificate chaining to the lender CA (no cert, rogue CA and expired certs refused), HSTS on
// HTTPS web responses; console and devtools bind to 127.0.0.1 only, devtools only in dev.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppKind } from '../../src/contracts/http.ts';
import { createApp } from '../../src/platform/http/app.ts';
import { connInfo } from '../../src/platform/http/context.ts';
import { ListenerConfigError, startListener, type RunningListener } from '../../src/platform/http/listeners.ts';
import { nullLogger } from '../../src/platform/logging/index.ts';
import { certThumbprintS256, derThumbprintS256 } from '../../src/platform/security/pki.ts';
import { FakeClock } from '../harness/index.ts';
import { testCerts, type TestCerts } from '../harness/certs.ts';
import { tlsRequest } from '../harness/tls.ts';

let certs: TestCerts;
const running: RunningListener[] = [];
const origins = new Map<AppKind, string>();

async function listen(kind: AppKind, o: { launchMode?: 'dev' | 'staging' | 'pilot' } = {}): Promise<RunningListener> {
  const h = createApp({
    kind, launchMode: o.launchMode ?? 'staging', https: true, origin: () => origins.get(kind) as string, plane: 'BO-B', clock: new FakeClock(),
    log: nullLogger, requestId: () => 'req_T' as never, trustProxyCidrs: [], rootDir: process.cwd(),
  });
  h.app.get('/whoami', (c) => {
    const ci = connInfo(c);
    return c.json({ protocol: ci.tlsProtocol, x5t: ci.peerCertificateDer ? derThumbprintS256(ci.peerCertificateDer) : null });
  });
  const l = await startListener({
    kind, app: h.app, host: kind === 'console' || kind === 'devtools' ? '127.0.0.1' : '127.0.0.1', port: 0,
    tls: { key: certs.server.keyPem, cert: certs.server.certPem }, launchMode: o.launchMode ?? 'staging',
    ...(kind === 'api' ? { clientCa: [certs.ca.certPem] } : {}),
  });
  origins.set(kind, l.origin);
  running.push(l);
  return l;
}

beforeAll(() => { certs = testCerts(); });
afterAll(async () => { for (const l of running) await l.close(); });

describe('web listeners over HTTPS', () => {
  it('negotiate TLS 1.3 and send HSTS on every HTTPS response', async () => {
    const web = await listen('web');
    const r = await tlsRequest({ url: `${web.origin}/whoami`, ca: [certs.ca.certPem] });
    expect(r.status).toBe(200);
    expect(r.protocol).toBe('TLSv1.3');
    expect(r.headers['strict-transport-security']).toBe('max-age=63072000; includeSubDomains; preload');
    const missing = await tlsRequest({ url: `${web.origin}/nada`, ca: [certs.ca.certPem] });
    expect(missing.status).toBe(404);
    expect(missing.headers['strict-transport-security']).toBe('max-age=63072000; includeSubDomains; preload');
    // TLS 1.2 still works with an AEAD suite
    const t12 = await tlsRequest({ url: `${web.origin}/whoami`, ca: [certs.ca.certPem], maxVersion: 'TLSv1.2' });
    expect(t12.protocol).toBe('TLSv1.2');
    expect(t12.cipher).toMatch(/GCM|CHACHA20/);
  });

  it('refuse a TLS 1.1 client on web, partner and console', async () => {
    for (const kind of ['partner', 'console'] as const) await listen(kind);
    for (const kind of ['web', 'partner', 'console'] as const) {
      await expect(tlsRequest({ url: `${origins.get(kind)}/whoami`, ca: [certs.ca.certPem], minVersion: 'TLSv1', maxVersion: 'TLSv1.1' })).rejects.toThrow();
    }
  });
});

describe('api listener (HTTPS + mTLS always)', () => {
  let api: RunningListener;
  beforeAll(async () => { api = await listen('api'); });

  it('accepts the Banco A client over TLS 1.3 and exposes its x5t#S256', async () => {
    const r = await tlsRequest({ url: `${api.origin}/whoami`, ca: [certs.ca.certPem], cert: certs.bancoaClient });
    expect(r.status).toBe(200);
    expect(r.protocol).toBe('TLSv1.3');
    expect(JSON.parse(r.body)).toEqual({ protocol: 'TLSv1.3', x5t: certThumbprintS256(certs.bancoaClient.certPem) });
    expect(r.headers['strict-transport-security']).toBeDefined();
  });

  it('refuses no client certificate, a rogue-CA certificate, an expired certificate and TLS 1.1', async () => {
    const url = `${api.origin}/whoami`;
    await expect(tlsRequest({ url, ca: [certs.ca.certPem] })).rejects.toThrow();
    await expect(tlsRequest({ url, ca: [certs.ca.certPem], cert: certs.rogueClient })).rejects.toThrow();
    await expect(tlsRequest({ url, ca: [certs.ca.certPem], cert: certs.expiredClient })).rejects.toThrow();
    await expect(tlsRequest({ url, ca: [certs.ca.certPem], cert: certs.bancoaClient, minVersion: 'TLSv1', maxVersion: 'TLSv1.1' })).rejects.toThrow();
  });
});

describe('listener placement', () => {
  it('console and devtools bind to 127.0.0.1 only; devtools only in dev; api never without TLS', async () => {
    const app = { fetch: () => new Response('x') };
    await expect(startListener({ kind: 'console', app, host: '0.0.0.0', port: 0, launchMode: 'dev' })).rejects.toThrow(ListenerConfigError);
    await expect(startListener({ kind: 'devtools', app, host: '127.0.0.1', port: 0, launchMode: 'staging' })).rejects.toThrow(/LAUNCH_MODE=dev/);
    await expect(startListener({ kind: 'api', app, host: '127.0.0.1', port: 0, launchMode: 'dev' })).rejects.toThrow(/mTLS/);
    const dev = await startListener({ kind: 'devtools', app, host: '127.0.0.1', port: 0, launchMode: 'dev' });
    expect(dev.origin).toMatch(/^http:\/\/localhost:\d+$/);
    await dev.close();
  });
});
