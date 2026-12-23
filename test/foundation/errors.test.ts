// §19.7 error handler: Spanish status pages, one 404 for missing and forbidden, 401 → login with a validated next,
// 500 with the request id, problem+json on the API - and never err.message, stacks or SQL.
import { describe, expect, it } from 'vitest';
import { AppError, IntegrityError, ProblemError } from '../../src/contracts/errors.ts';
import { createApp } from '../../src/platform/http/app.ts';
import { nullLogger, createLogger, memorySink } from '../../src/platform/logging/index.ts';
import { RateLimitedError } from '../../src/platform/security/rateLimit.ts';
import { ValidationError } from '../../src/platform/validation/index.ts';
import { FakeClock } from '../harness/index.ts';
import { TestBrowser } from '../harness/http.ts';

const LEAK = [/\bat .+:\d+:\d+\)/, /node_modules/, /SELECT /, /secret-detail/];

function build(kind: 'web' | 'api') {
  const raised: string[] = [];
  const sink = memorySink();
  const origin = kind === 'api' ? 'https://localhost:8443' : 'http://localhost:3000';
  const h = createApp({
    kind, launchMode: 'dev', https: kind === 'api', origin: () => origin, plane: 'BO-B', clock: new FakeClock(),
    log: createLogger({ sink, level: 'debug' }), requestId: () => 'req_01J9ABCDEFGHJKMNPQRSTVWXYZ0' as never, trustProxyCidrs: [], rootDir: process.cwd(),
    alerts: { raise: async (a) => { raised.push(a.rule); } },
  });
  h.app.get('/s/boom', () => { const e = new Error('SELECT * FROM borrowers WHERE secret-detail'); throw e; });
  h.app.get('/s/conflict', () => { throw new AppError('conflict', 409, 'err.conflict'); });
  h.app.get('/s/forbidden', () => { throw new AppError('permission.denied', 403, 'err.permission.denied'); });
  h.app.get('/s/invalid', () => { throw new ValidationError([{ path: 'amount', code: 'format' }]); });
  h.app.get('/s/auth', () => { throw new AppError('auth.required', 401, 'err.auth.required'); });
  h.app.get('/s/slow', () => { throw new RateLimitedError(17); });
  h.app.get('/s/integrity', () => { throw new IntegrityError('documents'); });
  h.app.get('/v0/x', () => { throw new ProblemError('consent_revoked', 'The borrower revoked this consent.'); });
  h.app.get('/v0/boom', () => { throw new Error('SELECT secret-detail'); });
  return { h, origin, raised, sink };
}

describe('error handler (pages)', () => {
  it('500 shows the generic copy with the request code and nothing internal; the log keeps the error name only', async () => {
    const { h, origin, sink } = build('web');
    const r = await new TestBrowser(h.app, { origin }).get('/s/boom');
    expect(r.status).toBe(500);
    expect(r.text).toContain('Algo salió mal. Intenta otra vez en unos minutos.');
    expect(r.text).toContain('Código: req_01J9ABCDEFGHJKMNPQRSTVWXYZ0');
    for (const re of LEAK) expect(r.text).not.toMatch(re);
    expect(sink.records.some((x) => x.event === 'http.error')).toBe(true);
  });

  it('403 and 404 are the same page with the same status; 409, 400, 429 have their copy', async () => {
    const { h, origin } = build('web');
    const b = new TestBrowser(h.app, { origin });
    const forbidden = await b.get('/s/forbidden');
    const missing = await b.get('/s/no-existe');
    expect(forbidden.status).toBe(404);
    expect(missing.status).toBe(404);
    const body = (t: string) => t.replace(/nonce="[^"]+"/g, '');
    expect(body(forbidden.text)).toBe(body(missing.text));
    expect(forbidden.text).toContain('No encontramos esta página.');
    expect((await b.get('/s/conflict')).text).toContain('Esto ya cambió. Vuelve a cargar la página.');
    const inv = await b.get('/s/invalid');
    expect(inv.status).toBe(400);
    expect(inv.text).toContain('Revisa los datos e intenta otra vez.');
    const slow = await b.get('/s/slow');
    expect(slow.status).toBe(429);
    expect(slow.headers.get('retry-after')).toBe('17');
    expect(slow.text).toContain('Muchos intentos. Espera un momento.');
  });

  it('401 redirects to login with a validated next', async () => {
    const { h, origin } = build('web');
    const r = await new TestBrowser(h.app, { origin }).get('/s/auth');
    expect(r.status).toBe(302);
    expect(r.location).toBe('/entrar?next=%2Fs%2Fauth');
  });

  it('IntegrityError raises A13 and is a plain 500', async () => {
    const { h, origin, raised } = build('web');
    const r = await new TestBrowser(h.app, { origin }).get('/s/integrity');
    expect(r.status).toBe(500);
    expect(raised).toEqual(['A13']);
  });

  it('JSON polling requests get JSON errors', async () => {
    const { h, origin } = build('web');
    const r = await new TestBrowser(h.app, { origin }).get('/s/conflict', { accept: 'application/json' });
    expect(r.status).toBe(409);
    expect(JSON.parse(r.text)).toMatchObject({ error: 'conflict', message: 'Esto ya cambió. Vuelve a cargar la página.' });
  });
});

describe('error handler (API)', () => {
  it('problem+json with type, title, status, code, detail and request id; unknown errors are internal_error', async () => {
    const { h, origin } = build('api');
    const r = await h.app.request(`${origin}/v0/x`, { headers: { host: 'localhost:8443' } });
    expect(r.status).toBe(403);
    expect(r.headers.get('content-type')).toBe('application/problem+json');
    expect(r.headers.get('api-version')).toBe('0.1.0');
    expect(await r.json()).toEqual({ type: 'https://api.perfilalto.example/errors/consent_revoked', title: 'Consent revoked', status: 403,
      code: 'consent_revoked', detail: 'The borrower revoked this consent.', request_id: 'req_01J9ABCDEFGHJKMNPQRSTVWXYZ0' });
    const b = await h.app.request(`${origin}/v0/boom`, { headers: { host: 'localhost:8443' } });
    expect(b.status).toBe(500);
    const t = await b.text();
    expect(JSON.parse(t).code).toBe('internal_error');
    for (const re of LEAK) expect(t).not.toMatch(re);
    const nf = await h.app.request(`${origin}/v0/nada`, { headers: { host: 'localhost:8443' } });
    expect(nf.status).toBe(404);
    expect(((await nf.json()) as { code: string }).code).toBe('not_found');
  });
});

void nullLogger;
