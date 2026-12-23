// §19.6 rate limits: the in-memory IP-prefix front limiter (300/min, burst 60) and rate_take() buckets on the data
// plane (role-prefixed keys, app clock). Session-level limits are covered by the borrower/org auth suites.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/platform/http/app.ts';
import { nullLogger } from '../../src/platform/logging/index.ts';
import { MemoryRateLimiter, rateTake } from '../../src/platform/security/rateLimit.ts';
import { claims, FakeClock, openTestPlane, type TestPlane } from '../harness/index.ts';
import { TestBrowser } from '../harness/http.ts';

describe('IP-prefix front limiter', () => {
  it('allows a burst of 60, then 429 with Retry-After; refills at 5/s', async () => {
    const clock = new FakeClock();
    const h = createApp({
      kind: 'web', launchMode: 'dev', https: false, origin: () => 'http://localhost:3000', plane: 'BO-B', clock, log: nullLogger,
      requestId: () => 'req_T' as never, trustProxyCidrs: [], rootDir: process.cwd(), limiter: new MemoryRateLimiter(clock),
    });
    h.app.get('/ping', (c) => c.text('pong'));
    const b = new TestBrowser(h.app, { origin: 'http://localhost:3000', remoteAddress: '10.1.2.3' });
    for (let i = 0; i < 60; i++) expect((await b.get('/ping')).status).toBe(200);
    const refused = await b.get('/ping');
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('1');
    // the same /24 shares the bucket; another prefix does not
    expect((await new TestBrowser(h.app, { origin: 'http://localhost:3000', remoteAddress: '10.1.2.99' }).get('/ping')).status).toBe(429);
    expect((await new TestBrowser(h.app, { origin: 'http://localhost:3000', remoteAddress: '10.1.3.1' }).get('/ping')).status).toBe(200);
    clock.advance('1s');
    for (let i = 0; i < 5; i++) expect((await b.get('/ping')).status).toBe(200);
    expect((await b.get('/ping')).status).toBe(429);
  });

  it('X-Forwarded-For is ignored unless the peer is a trusted proxy', async () => {
    const clock = new FakeClock();
    const mk = (trust: string[]) => {
      const h = createApp({
        kind: 'web', launchMode: 'dev', https: false, origin: () => 'http://localhost:3000', plane: 'BO-B', clock, log: nullLogger,
        requestId: () => 'req_T' as never, trustProxyCidrs: trust, rootDir: process.cwd(),
      });
      h.app.get('/ip', (c) => c.text(h.clientIp(c)));
      return h;
    };
    const plain = mk([]);
    const proxied = mk(['127.0.0.1/32']);
    const xff = { 'x-forwarded-for': '203.0.113.9, 127.0.0.1' };
    expect((await new TestBrowser(plain.app, { origin: 'http://localhost:3000' }).get('/ip', xff)).text).toBe('127.0.0.1');
    expect((await new TestBrowser(proxied.app, { origin: 'http://localhost:3000' }).get('/ip', xff)).text).toBe('203.0.113.9');
  });
});

describe('rate_take() buckets', () => {
  let t: TestPlane;
  beforeAll(async () => { t = await openTestPlane(); });
  afterAll(() => t.close());

  it('takes tokens on the app clock and reports retry_after; the prefix must match the role', async () => {
    const take = () => t.db.withRole('app_public', claims.public(), (tx) => rateTake(tx, 'pub:complaint:1.2.3.0/24', 5, 5 / 3600));
    for (let i = 0; i < 5; i++) expect((await take()).allowed).toBe(true);
    const r = await take();
    expect(r.allowed).toBe(false);
    expect(r.retryAfterS).toBeGreaterThan(600);
    t.clock.advance('13m');
    expect((await take()).allowed).toBe(true);
    await expect(t.db.withRole('app_public', claims.public(), (tx) => rateTake(tx, 'brw:x', 1, 1))).rejects.toThrow(/prefix/);
  });
});
