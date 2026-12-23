// createEdge().listen(): every listener of §3.1 on port 0 (web/partner/console HTTPS in staging, api HTTPS + mTLS,
// devtools only in dev), the origins follow the real ports, and the boot warning lists the unserved route constants.
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RunningListener } from '../../src/platform/http/listeners.ts';
import { testCerts, type TestCerts } from '../harness/certs.ts';
import { openTestEdge, type TestEdge } from '../harness/edge.ts';
import { tlsRequest } from '../harness/tls.ts';

let certs: TestCerts;
const tlsOf = (c: TestCerts) => ({ server: { key: c.server.keyPem, cert: c.server.certPem }, lenderClientCa: [c.ca.certPem],
  webhookClient: c.webhookClient, lenderServerCa: [c.ca.certPem] });

describe('edge listeners (staging-like: HTTPS everywhere)', () => {
  let t: TestEdge;
  let ls: RunningListener[];
  beforeAll(async () => {
    certs = testCerts();
    t = await openTestEdge({ config: { launchMode: 'staging', https: true, providers: undefined }, tls: tlsOf(certs) });
    ls = await t.edge.listen({ ports: { web: 0, partner: 0, console: 0, api: 0, devtools: 0, httpRedirect: 0 } });
  });
  afterAll(async () => { for (const l of ls) await l.close(); await t.close(); });

  it('starts web, partner, console and api (no devtools outside dev), HTTPS with HSTS, origins updated', async () => {
    expect(ls.filter((l) => !l.role).map((l) => l.kind).sort()).toEqual(['api', 'console', 'partner', 'web']);
    for (const kind of ['web', 'partner', 'console'] as const) {
      expect(t.edge.origins[kind]).toBe(ls.find((l) => l.kind === kind)?.origin);
      const r = await tlsRequest({ url: `${t.edge.origins[kind]}/nada`, ca: [certs.ca.certPem] });
      expect(r.status).toBe(404);
      expect(r.protocol).toBe('TLSv1.3');
      expect(r.headers['strict-transport-security']).toBe('max-age=63072000; includeSubDomains; preload');
      await expect(tlsRequest({ url: `${t.edge.origins[kind]}/nada`, ca: [certs.ca.certPem], minVersion: 'TLSv1', maxVersion: 'TLSv1.1' })).rejects.toThrow();
    }
    await expect(tlsRequest({ url: `${t.edge.origins.api}/.well-known/jwks.json`, ca: [certs.ca.certPem] })).rejects.toThrow();
    const jwks = await tlsRequest({ url: `${t.edge.origins.api}/.well-known/jwks.json`, ca: [certs.ca.certPem], cert: certs.bancoaClient });
    expect(jwks.status).toBe(200);
    expect(t.edge.webhooks).not.toBeNull();
    expect(t.edge.jobs().map((j) => j.name).sort()).toEqual(['auth.offboard_sync', 'notify.dispatch', 'webhooks.dispatch']);
  });

  it('plain HTTP only redirects to the HTTPS web origin (§5.10): GET → 301 same path, other methods → 400', async () => {
    const r = ls.find((l) => l.role === 'redirect') as RunningListener;
    expect(r).toBeDefined();
    const get = await new Promise<{ status: number; location?: string }>((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: r.port, path: '/s/inicio?x=1', headers: { host: 'evil.example' } }, (res) => {
        res.resume(); resolve({ status: res.statusCode ?? 0, ...(res.headers.location ? { location: res.headers.location } : {}) });
      }).on('error', reject);
    });
    expect(get).toEqual({ status: 301, location: `${t.edge.origins.web}/s/inicio?x=1` });
    const post = await new Promise<number>((resolve, reject) => {
      const q = http.request({ host: '127.0.0.1', port: r.port, path: '/entrar', method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' } },
        (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      q.on('error', reject);
      q.end('pin=274915');
    });
    expect(post).toBe(400);
  });

  it('lists the route constants nobody serves yet (boot warning)', () => {
    const unserved = t.edge.unservedRoutes();
    expect(unserved).toContain('web /s/inicio');
    expect(unserved).not.toContain('web /salir');
    expect(unserved).not.toContain('api /oauth/token');
    expect(unserved).not.toContain('partner /entrar');
  });
});

describe('edge listeners (dev: plain HTTP + devtools on 127.0.0.1)', () => {
  it('serves devtools only in dev, bound to 127.0.0.1', async () => {
    const t = await openTestEdge();
    const ls = await t.edge.listen({ ports: { web: 0, partner: 0, console: 0, api: 0, devtools: 0 } });
    try {
      expect(ls.map((l) => l.kind).sort()).toEqual(['console', 'devtools', 'partner', 'web']);   // no TLS material: no api listener
      const dev = ls.find((l) => l.kind === 'devtools') as RunningListener;
      expect((dev.server.address() as { address: string }).address).toBe('127.0.0.1');
      const status = await new Promise<number>((resolve, reject) => {
        http.get(`${t.edge.origins.devtools}/`, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).on('error', reject);
      });
      expect(status).toBe(200);
      const con = ls.find((l) => l.kind === 'console') as RunningListener;
      expect((con.server.address() as { address: string }).address).toBe('127.0.0.1');
    } finally {
      for (const l of ls) await l.close();
      await t.close();
    }
  });
});
