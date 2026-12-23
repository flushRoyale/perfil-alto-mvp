// §8.4-8.5 webhooks: RFC 9421 signatures verifiable with our JWKS, delivery over mTLS with our webhook client
// certificate, at-least-once in order per consent (consent_seq), the retry schedule 1 m … 24 h ×3, then dead + A14,
// and the SSRF / HTTPS-only guard.
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PERSONAS } from '../../src/contracts/personas.ts';
import type { Uuid } from '../../src/contracts/primitives.ts';
import { ed25519FromJwk } from '../../src/platform/crypto/ed25519.ts';
import { HTTPSIG_COMPONENTS, verifyHttpMessage } from '../../src/platform/crypto/httpsig.ts';
import { createOutbound } from '../../src/platform/http/outbound.ts';
import { WEBHOOK_BACKOFF_MS, createWebhookDispatcher, enqueueWebhook, httpsTransport, type WebhookTransport } from '../../src/platform/webhooks/index.ts';
import { adminSql, claims, grantConsent, insertBorrower, insertGrantee, type BorrowerFixture } from '../harness/index.ts';
import { seedBancoAApiClient } from '../harness/apiClient.ts';
import { testCerts, type TestCerts } from '../harness/certs.ts';
import { openTestEdge, type TestEdge } from '../harness/edge.ts';

interface Received { headers: Record<string, string>; body: string; clientCn: string | null; url: string }

let t: TestEdge;
let certs: TestCerts;
let server: https.Server;
let receiverUrl: string;
const received: Received[] = [];
const statusQueue: number[] = [];
let b: BorrowerFixture;

beforeAll(async () => {
  certs = testCerts();
  t = await openTestEdge();
  await insertGrantee(t.bob);
  await seedBancoAApiClient(t.ctl.db, certs.bancoaClient);
  b = await insertBorrower(t.bob);
  server = https.createServer({ key: certs.mockBancoAServer.keyPem, cert: certs.mockBancoAServer.certPem, ca: [certs.ca.certPem], requestCert: true, rejectUnauthorized: true },
    (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const peer = (req.socket as TLSSocket).getPeerCertificate();
        received.push({ headers: req.headers as Record<string, string>, body: Buffer.concat(chunks).toString('utf8'), clientCn: (peer?.subject?.CN as string | undefined) ?? null, url: req.url ?? '' });
        res.statusCode = statusQueue.shift() ?? 200;
        res.end('ok');
      });
    });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  receiverUrl = `https://localhost:${(server.address() as AddressInfo).port}/webhooks/perfilalto`;
  await adminSql(t.ctl.db, 'UPDATE api_clients SET webhook_url = $1', [receiverUrl]);
});
afterAll(async () => { server.closeAllConnections(); await new Promise((r) => server.close(r)); await t.close(); });
beforeEach(() => { received.length = 0; statusQueue.length = 0; });

const realDispatcher = () => createWebhookDispatcher({
  control: t.control, clock: t.clock, outbound: createOutbound({ clock: t.clock }),
  transport: httpsTransport({ clientCert: certs.webhookClient, ca: [certs.ca.certPem], allowLoopback: true }), alerts: { raise: async (a) => { t.alerts.push({ rule: a.rule, severity: a.severity, dedupeKey: a.dedupeKey, subject: { ...a.subject } }); } },
});

async function enqueue(consentId: string, type: 'consent.granted' | 'consent.revoked' | 'profile.updated', payload: Record<string, unknown> = {}): Promise<Uuid> {
  return t.bob.db.withRole('app_system', claims.system('test'), (tx) => enqueueWebhook(tx, { kick: (n) => t.kicks.push(n) }, {
    id: t.bob.ids.uuid(), lenderId: PERSONAS.orgs.bancoa.id, eventId: t.bob.ids.uuid(), eventType: type, consentId, payload: { consent_id: consentId, ...payload } }));
}

describe('signed delivery over mTLS', () => {
  it('POSTs the §8.4 body with an RFC 9421 signature our JWKS verifies, presenting our webhook client certificate', async () => {
    const c = await grantConsent(t.bob, b);
    const id = await enqueue(c.consentId, 'consent.granted', { purpose: 'loan_evaluation' });
    expect(t.kicks).toContain('webhooks.dispatch');
    const stats = await realDispatcher().runOnce(t.plane);
    expect(stats).toEqual({ delivered: 1, failed: 0, dead: 0 });
    expect(received).toHaveLength(1);
    const got = received[0] as Received;
    expect(got.clientCn).toBe('client-perfilalto-webhooks');
    const body = JSON.parse(got.body) as Record<string, unknown>;
    const row = (await adminSql<{ event_id: string; status: string; consent_seq: number }>(t.bob.db, 'SELECT event_id, status, consent_seq FROM webhook_outbox WHERE id = $1', [id]))[0];
    expect(row?.status).toBe('delivered');
    expect(body).toMatchObject({ id: row?.event_id, type: 'consent.granted', plane: 'BO-B', consent_seq: 1, data: { consent_id: c.consentId, purpose: 'loan_evaluation' } });
    expect(got.headers['x-perfilalto-event-id']).toBe(row?.event_id);
    const jwk = t.bob.kms.publicJwks().keys.find((k) => k.kid.includes('-wh-'));
    const v = await verifyHttpMessage({ method: 'POST', targetUri: receiverUrl, headers: got.headers }, {
      required: HTTPSIG_COMPONENTS.webhook, now: t.clock.now(), body: Buffer.from(got.body), resolveKey: (kid) => (kid === jwk?.kid ? ed25519FromJwk(jwk) : null),
    });
    expect(v).toMatchObject({ ok: true, keyId: 'bo-b-wh-1' });
  });

  it('delivers in order per consent: a failing first event holds back the later ones of that consent only', async () => {
    const a = await grantConsent(t.bob, b);
    const other = await grantConsent(t.bob, b);
    const a1 = await enqueue(a.consentId, 'consent.granted');
    await enqueue(a.consentId, 'profile.updated', { n: 2 });
    await enqueue(a.consentId, 'profile.updated', { n: 3 });
    await enqueue(other.consentId, 'consent.granted');
    statusQueue.push(500);
    const d = realDispatcher();
    await d.runOnce(t.plane);
    expect(received.map((r) => JSON.parse(r.body).data.consent_id)).toEqual([a.consentId, other.consentId]);   // a#1 failed, b delivered
    const failed = (await adminSql<{ status: string; attempts: number; next_attempt_at: Date }>(t.bob.db, 'SELECT status, attempts, next_attempt_at FROM webhook_outbox WHERE id = $1', [a1]))[0];
    expect(failed?.status).toBe('failed');
    expect((failed?.next_attempt_at.getTime() ?? 0) - t.clock.now().getTime()).toBe(60_000);
    received.length = 0;
    await d.runOnce(t.plane);
    expect(received).toHaveLength(0);                                // nothing of consent a may overtake its #1
    t.clock.advance('61s');
    for (let i = 0; i < 3; i++) await d.runOnce(t.plane);
    expect(received.map((r) => JSON.parse(r.body).consent_seq)).toEqual([1, 2, 3]);
  });
});

describe('retries, dead letters and guards', () => {
  it('follows 1 m, 5 m, 15 m, 1 h, 6 h, 24 h ×3, then dead + A14', async () => {
    const c = await grantConsent(t.bob, b);
    const id = await enqueue(c.consentId, 'consent.granted');
    const failing: WebhookTransport = { deliver: async () => ({ status: 503 }) };
    const d = createWebhookDispatcher({ control: t.control, clock: t.clock, outbound: createOutbound({ clock: t.clock, failureThreshold: 1000 }), transport: failing,
      alerts: { raise: async (a) => { t.alerts.push({ rule: a.rule, severity: a.severity, dedupeKey: a.dedupeKey, subject: { ...a.subject } }); } } });
    const waits: number[] = [];
    for (let attempt = 1; attempt <= 9; attempt++) {
      await d.runOnce(t.plane);
      const r = (await adminSql<{ status: string; attempts: number; next_attempt_at: Date; last_error: string }>(t.bob.db,
        'SELECT status, attempts, next_attempt_at, last_error FROM webhook_outbox WHERE id = $1', [id]))[0];
      expect(r?.attempts).toBe(attempt);
      expect(r?.last_error).toBe('http_503');
      if (attempt < 9) {
        expect(r?.status).toBe('failed');
        const wait = (r?.next_attempt_at.getTime() ?? 0) - t.clock.now().getTime();
        waits.push(wait);
        t.clock.advance(wait);
      } else {
        expect(r?.status).toBe('dead');
      }
    }
    expect(waits).toEqual([...WEBHOOK_BACKOFF_MS]);
    expect(t.alerts.some((a) => a.rule === 'A14')).toBe(true);
  });

  it('refuses non-HTTPS and private-address URLs before connecting; a server outside the lender CA fails TLS', async () => {
    const tr = httpsTransport({ clientCert: certs.webhookClient, ca: [certs.ca.certPem], allowLoopback: false });
    await expect(tr.deliver({ url: 'http://localhost/x', headers: {}, body: Buffer.alloc(0), timeoutMs: 1000 })).rejects.toThrow('not_https');
    await expect(tr.deliver({ url: 'https://10.1.2.3/x', headers: {}, body: Buffer.alloc(0), timeoutMs: 1000 })).rejects.toThrow('ssrf_blocked');
    await expect(tr.deliver({ url: receiverUrl, headers: {}, body: Buffer.alloc(0), timeoutMs: 1000 })).rejects.toThrow('ssrf_blocked');   // loopback outside dev
    const otherCa = httpsTransport({ clientCert: certs.webhookClient, ca: [certs.rogueCa.certPem], allowLoopback: true });
    await expect(otherCa.deliver({ url: receiverUrl, headers: {}, body: Buffer.from('{}'), timeoutMs: 2000 })).rejects.toThrow(/tls|network/);
  });
});
