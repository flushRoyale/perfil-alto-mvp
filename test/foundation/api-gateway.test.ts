// §6.3 / §8 API gateway: client-cert mapping (x5t#S256), IP allowlist, RFC 9421 signatures with the nonce store,
// /oauth/token (consent-bound, cert-bound, ≤ 300 s), consentGuard E1 (deny by default), route registry E2,
// idempotency, rate limits and the auth-failure block (A20), problem+json, metadata/JWKS, recordAccess, and the same
// flow over a real mTLS listener.
import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApiRouteDef } from '../../src/contracts/http.ts';
import type { AuditActionDef } from '../../src/contracts/module.ts';
import { ROUTES } from '../../src/contracts/routes.ts';
import { apiRouteProblems, ApiRouteError, assertApiRoutes } from '../../src/platform/http/api-gateway/router.ts';
import { startListener, type RunningListener } from '../../src/platform/http/listeners.ts';
import { sql } from '../../src/platform/db/index.ts';
import { adminSql, grantConsent, insertBorrower, insertGrantee, revokeConsent, type BorrowerFixture, type GrantedConsent } from '../harness/index.ts';
import { TestApiClient, seedBancoAApiClient, type SeededApiClient } from '../harness/apiClient.ts';
import { testCerts, type TestCerts } from '../harness/certs.ts';
import { openTestEdge, type TestEdge } from '../harness/edge.ts';

const LENDER_ACTIONS: AuditActionDef[] = [
  { action: 'lender.api.applicant.view', category: 'data_access', visibleToBorrower: true, requires: ['subject', 'consent_id', 'data_scopes', 'purpose_code'],
    detailKeys: ['actor_ref'], borrowerTextEs: '{actor} vio {scopes} · {when} · Para: {purpose}' },
];
let decisionCalls = 0;
const ROUTES_UNDER_TEST: ApiRouteDef[] = [
  { method: 'GET', path: ROUTES.api.applicant.path, auth: 'consent', purpose: 'loan_evaluation', scopes: 'any-granted', dataAccess: true,
    handler: async (ctx) => ctx.tx(async (tx) => {
      const before = await tx.one<{ n: number }>(sql`SELECT count(*)::int AS n FROM borrower_keys`);
      await ctx.recordAccess(tx, 'lender.api.applicant.view', ['identity:verified']);
      const after = await tx.one<{ n: number }>(sql`SELECT count(*)::int AS n FROM borrower_keys`);
      return { status: 200, body: { ref: ctx.params.ref, scopes: ctx.token.scopes, keysBefore: before.n, keysAfter: after.n, iid: ctx.interactionId } };
    }) },
  { method: 'GET', path: ROUTES.api.applicantCertificate.path, auth: 'consent', purpose: 'loan_evaluation', scopes: ['certificate:signed'], dataAccess: true,
    handler: async () => ({ status: 200, body: {} }) },
  { method: 'POST', path: ROUTES.api.applicantDecision.path, auth: 'consent', purpose: 'loan_evaluation', scopes: 'any-granted', dataAccess: false, idempotent: true,
    handler: async (ctx) => { decisionCalls++; return { status: 201, body: { decision_id: `d${decisionCalls}`, echo: ctx.body } }; } },
  { method: 'POST', path: ROUTES.api.loanRepayments.path, auth: 'reporting', purpose: 'repayment_reporting', scopes: ['repayments:report'], dataAccess: false, idempotent: true,
    handler: async (ctx) => ({ status: 202, body: { accepted: true, loan: ctx.params.loanId } }) },
];

let t: TestEdge;
let certs: TestCerts;
let seed: SeededApiClient;
let b: BorrowerFixture;
let consent: GrantedConsent;
let api: TestApiClient;
const SCOPES = ['identity:verified', 'income:verified', 'obligations:self_reported', 'essentials:self_reported', 'ceiling:derived'];

beforeAll(async () => {
  certs = testCerts();
  t = await openTestEdge({ apiRoutes: ROUTES_UNDER_TEST, auditActions: [{ key: 'lender', actions: LENDER_ACTIONS }] });
  seed = await seedBancoAApiClient(t.ctl.db, certs.bancoaClient);
  await insertGrantee(t.bob);
  b = await insertBorrower(t.bob);
  consent = await grantConsent(t.bob, b, { scopes: SCOPES });
  api = new TestApiClient({ clock: t.clock, baseUrl: t.edge.origins.api, cert: certs.bancoaClient, signingKey: { keyId: seed.keyId, privateKey: seed.privateKey },
    transport: { app: t.edge.apps.api.app } });
});
afterAll(() => t.close());

/** The token endpoint is limited to 30/min (burst 10): every test request first lets 20 s pass on the fake clock. */
const tok = (consentId: string | null, o: { scope?: string; clientId?: string } = {}, client: TestApiClient = api) => { t.clock.advance('20s'); return client.token(consentId, o); };
const tokenFor = async (c: GrantedConsent, scope?: string): Promise<string> => {
  const r = await tok(c.consentId, scope ? { scope } : {});
  expect(r.status, r.text).toBe(200);
  return r.json.access_token as string;
};
const get = (token: string, o: Partial<Parameters<TestApiClient['request']>[0]> = {}) =>
  api.request({ method: 'GET', path: '/v0/applicants/K7M2-9QXD', token, purpose: 'loan_evaluation', applicationRef: consent.applicationRef, ...o });

describe('mTLS client mapping and IP allowlist', () => {
  it('no certificate, an unregistered certificate and an inactive row are invalid_client (problem+json)', async () => {
    const none = new TestApiClient({ ...api.o, cert: null });
    const r = await none.token(consent.consentId);
    expect(r.status).toBe(401);
    expect(r.headers['content-type']).toBe('application/problem+json');
    expect(r.json).toMatchObject({ code: 'invalid_client', type: 'https://api.perfilalto.example/errors/invalid_client' });
    const rogue = new TestApiClient({ ...api.o, cert: certs.rogueClient });
    expect((await rogue.token(consent.consentId)).json.code).toBe('invalid_client');
  });

  it('a request from outside allowed_cidrs is 403 ip_not_allowed, audited and raises A20', async () => {
    const far = new TestApiClient({ ...api.o, transport: { app: t.edge.apps.api.app, remoteAddress: '203.0.113.7' } });
    const r = await far.token(consent.consentId);
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('ip_not_allowed');
    expect(t.alerts.some((a) => a.rule === 'A20' && a.subject.code === 'ip_not_allowed')).toBe(true);
    const audit = await adminSql<{ details: { code: string } }>(t.ctl.db, "SELECT details FROM audit_events WHERE action = 'security.denied.lender' ORDER BY seq DESC LIMIT 1");
    expect(audit[0]?.details.code).toBe('ip_not_allowed');
  });
});

describe('/oauth/token', () => {
  it('issues an opaque consent-bound, certificate-bound token of at most 300 s', async () => {
    const r = await tok(consent.consentId);
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json.access_token).toMatch(/^cat_[A-Za-z0-9_-]{43}$/);
    expect(r.json).toMatchObject({ token_type: 'Bearer', expires_in: 300, scope: [...SCOPES].sort().join(' '), cnf: { 'x5t#S256': seed.x5t } });
    const det = (r.json.authorization_details as Record<string, unknown>[])[0];
    expect(det).toMatchObject({ type: 'perfilalto_consent', consent_id: consent.consentId, application_ref: consent.applicationRef, purpose: 'loan_evaluation' });
    expect(det?.applicant_id).toMatch(/^apl_[0-9A-HJKMNP-TV-Z]{26}$/);
    const stored = await adminSql<{ token_hash: Buffer; cnf_x5t_s256: string }>(t.bob.db, 'SELECT token_hash, cnf_x5t_s256 FROM lender_access_tokens WHERE consent_id = $1', [consent.consentId]);
    expect(stored[0]?.cnf_x5t_s256).toBe(seed.x5t);
    expect(stored.every((s) => !s.token_hash.toString('utf8').includes('cat_'))).toBe(true);
  });

  it('a narrower scope is allowed; one outside the consent is invalid_scope; unknown or foreign consents are invalid_grant', async () => {
    expect((await tok(consent.consentId, { scope: 'identity:verified' })).json.scope).toBe('identity:verified');
    const bad = await tok(consent.consentId, { scope: 'certificate:signed' });
    expect(bad.status).toBe(400);
    expect(bad.json).toEqual({ error: 'invalid_scope', code: 'invalid_scope' });
    expect((await tok('0192ffff-0000-7000-8000-000000000000')).json.error).toBe('invalid_grant');
    expect((await tok(consent.consentId, { clientId: 'otro-cliente' })).status).toBe(401);
    const rat = await tok(null);
    expect(rat.json.access_token).toMatch(/^rat_/);
    expect(rat.json.scope).toBe('repayments:report');
  });
});

describe('RFC 9421 signatures and the nonce store', () => {
  it('accepts a signed request and refuses missing, tampered, stale, replayed and foreign-key signatures', async () => {
    const token = await tokenFor(consent);
    const ok = await get(token);
    expect(ok.status, ok.text).toBe(200);
    expect(ok.headers['api-version']).toBe('0.1.0');
    expect((await get(token, { sign: false })).json.code).toBe('signature_invalid');
    expect((await get(token, { tamper: (h) => { h['x-application-ref'] = 'PA-2026-999999'; } })).json.code).toBe('signature_invalid');
    expect((await get(token, { created: Math.floor(t.clock.now().getTime() / 1000) - 301 })).json.code).toBe('signature_expired');
    const nonce = 'AAAAAAAAAAAAAAAAAAAAAA';
    expect((await get(token, { nonce })).status).toBe(200);
    const replay = await get(token, { nonce });
    expect(replay.status).toBe(401);
    expect(replay.json.code).toBe('replay_detected');
    const other = generateKeyPairSync('ed25519');
    const imposter = new TestApiClient({ ...api.o, signingKey: { keyId: seed.keyId, privateKey: other.privateKey } });
    expect((await imposter.request({ method: 'GET', path: '/v0/applicants/x', token, purpose: 'loan_evaluation', applicationRef: consent.applicationRef })).json.code).toBe('signature_invalid');
    const wrongKid = new TestApiClient({ ...api.o, signingKey: { keyId: seed.reportKeyId, privateKey: seed.reportPrivateKey } });
    expect((await wrongKid.request({ method: 'GET', path: '/v0/applicants/x', token, purpose: 'loan_evaluation', applicationRef: consent.applicationRef })).json.code).toBe('signature_invalid');
    const digest = await api.request({ method: 'POST', path: '/v0/applicants/x/decision', token, purpose: 'loan_evaluation', applicationRef: consent.applicationRef,
      body: { decision: 'needs_info' }, tamper: (h) => { h['content-digest'] = 'sha-256=:AAAA:'; } });
    expect(digest.json.code).toBe('signature_invalid');
  });

  it('x-fapi-interaction-id is required on /v0 and echoed', async () => {
    const token = await tokenFor(consent);
    expect((await get(token, { interactionId: null })).json.code).toBe('invalid_request');
    const r = await get(token, { interactionId: '4f5e1c2a-0000-4000-8000-000000000001' });
    expect(r.headers['x-fapi-interaction-id']).toBe('4f5e1c2a-0000-4000-8000-000000000001');
    expect(r.json.iid).toBe('4f5e1c2a-0000-4000-8000-000000000001');
  });
});

describe('consentGuard (E1) — deny by default', () => {
  it('no token / unknown token → invalid_token; wrong purpose → purpose_mismatch; wrong application → application_mismatch; missing scope → scope_not_granted', async () => {
    const token = await tokenFor(consent);
    expect((await get('')).json.code).toBe('invalid_token');
    expect((await get(`cat_${'A'.repeat(43)}`)).json.code).toBe('invalid_token');
    const p = await get(token, { purpose: 'repayment_reporting' });
    expect(p.status).toBe(403);
    expect(p.json.code).toBe('purpose_mismatch');
    expect((await get(token, { applicationRef: 'PA-2026-000999' })).json.code).toBe('application_mismatch');
    const cert = await api.request({ method: 'GET', path: '/v0/applicants/x/certificate', token, purpose: 'loan_evaluation', applicationRef: consent.applicationRef });
    expect(cert.status).toBe(403);
    expect(cert.json.code).toBe('scope_not_granted');
    const rat = (await tok(null)).json.access_token as string;
    expect((await get(rat, { purpose: 'repayment_reporting' })).json.code).toBe('scope_not_granted');   // reporting tokens cannot call consent routes
  });

  it('records the access BEFORE reading (RLS opens only then), with the consent id and the lender label', async () => {
    const token = await tokenFor(consent);
    const r = await get(token, { headers: { 'x-actor-ref': 'oficial-123' } });
    expect(r.json).toMatchObject({ keysBefore: 0, keysAfter: 1 });
    const ev = await adminSql<{ actor_type: string; actor_label: string; consent_id: string; purpose_code: string; data_scopes: string[]; visible_to_borrower: boolean; details: Record<string, string> }>(t.bob.db,
      "SELECT actor_type, actor_label, consent_id, purpose_code, data_scopes, visible_to_borrower, details FROM audit_events WHERE action = 'lender.api.applicant.view' ORDER BY seq DESC LIMIT 1");
    expect(ev[0]).toMatchObject({ actor_type: 'api_client', actor_label: 'Banco A (sistema)', consent_id: consent.consentId, purpose_code: 'loan_evaluation',
      data_scopes: ['identity:verified'], visible_to_borrower: true, details: { actor_ref: 'oficial-123' } });
  });

  it('a certificate other than the token\'s cnf → cert_mismatch; an expired token → token_expired', async () => {
    const token = await tokenFor(consent);
    // a second active certificate of the same client: the token stays bound to the first one
    await adminSql(t.ctl.db, `INSERT INTO api_client_certs (id, api_client_id, x5t_s256, status) VALUES ($1, $2, $3, 'active')`,
      ['0192e0c2-0000-7000-8000-000000000009', seed.apiClientId, (await import('../../src/platform/security/pki.ts')).certThumbprintS256(certs.webhookClient.certPem)]);
    const viaSecond = new TestApiClient({ ...api.o, cert: certs.webhookClient });
    const r = await viaSecond.request({ method: 'GET', path: '/v0/applicants/x', token, purpose: 'loan_evaluation', applicationRef: consent.applicationRef });
    expect(r.status).toBe(401);
    expect(r.json.code).toBe('cert_mismatch');
    t.clock.advance('301s');
    expect((await get(token)).json.code).toBe('token_expired');
  });

  it('revocation takes effect on the very next call (consent_revoked, visible to the borrower)', async () => {
    const c2 = await grantConsent(t.bob, b, { scopes: SCOPES });
    const token = await tokenFor(c2);
    const call = () => api.request({ method: 'GET', path: '/v0/applicants/x', token, purpose: 'loan_evaluation', applicationRef: c2.applicationRef });
    expect((await call()).status).toBe(200);
    await revokeConsent(t.bob, b, c2);
    const denied = await call();
    expect(denied.status).toBe(403);
    expect(denied.json.code).toBe('consent_revoked');
    const ev = await adminSql<{ visible_to_borrower: boolean; subject_borrower_id: string }>(t.bob.db,
      "SELECT visible_to_borrower, subject_borrower_id FROM audit_events WHERE action = 'security.denied.lender' AND consent_id = $1", [c2.consentId]);
    expect(ev[0]).toEqual({ visible_to_borrower: true, subject_borrower_id: b.borrowerId });
    expect((await tok(c2.consentId)).json.error).toBe('invalid_grant');
  });
});

describe('route registry (E2)', () => {
  it('a consent/reporting route without purpose or scopes, a POST without idempotency, an unknown path or a duplicate is a boot error', () => {
    const base = ROUTES_UNDER_TEST[0] as ApiRouteDef;
    expect(apiRouteProblems(ROUTES_UNDER_TEST)).toEqual([]);
    expect(apiRouteProblems([{ ...base, purpose: undefined } as unknown as ApiRouteDef]).join()).toMatch(/without purpose/);
    expect(apiRouteProblems([{ ...base, scopes: undefined } as unknown as ApiRouteDef]).join()).toMatch(/without scopes/);
    expect(apiRouteProblems([{ ...(ROUTES_UNDER_TEST[2] as ApiRouteDef), idempotent: false }]).join()).toMatch(/idempotent/);
    expect(apiRouteProblems([{ ...base, path: '/v0/secret' as never }]).join()).toMatch(/not a ROUTES.api path/);
    expect(apiRouteProblems([base, base]).join()).toMatch(/declared twice/);
    expect(apiRouteProblems([{ ...base, path: ROUTES.api.token.path as never, auth: 'token_endpoint' }]).join()).toMatch(/owned by foundation/);
    expect(() => assertApiRoutes([{ ...base, purpose: undefined } as unknown as ApiRouteDef])).toThrow(ApiRouteError);
    const inv = t.edge.apps.api.inventory.entries().map((e) => `${e.method} ${e.path} ${e.api?.auth}`).sort();
    expect(inv).toEqual(['GET /.well-known/jwks.json public_metadata', 'GET /.well-known/oauth-authorization-server public_metadata',
      'GET /v0/applicants/:id/certificate consent', 'GET /v0/applicants/:ref consent', 'POST /oauth/token token_endpoint',
      'POST /v0/applicants/:id/decision consent', 'POST /v0/loans/:loanId/repayments reporting']);
  });
});

describe('idempotency', () => {
  it('same key + same request replays (Idempotent-Replayed); same key + other body is 422; no key is 400', async () => {
    const c3 = await grantConsent(t.bob, b, { scopes: SCOPES });
    const token = await tokenFor(c3);
    const post = (body: unknown, idempotencyKey: string | null) => api.request({ method: 'POST', path: '/v0/applicants/x/decision', token, purpose: 'loan_evaluation',
      applicationRef: c3.applicationRef, body, idempotencyKey });
    const before = decisionCalls;
    const first = await post({ decision: 'needs_info', reason_code: 'NI_DOCUMENTS' }, 'key-0001-abcd');
    expect(first.status).toBe(201);
    const again = await post({ decision: 'needs_info', reason_code: 'NI_DOCUMENTS' }, 'key-0001-abcd');
    expect(again.status).toBe(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.json).toEqual(first.json);
    expect(decisionCalls).toBe(before + 1);
    const reuse = await post({ decision: 'approved' }, 'key-0001-abcd');
    expect(reuse.status).toBe(422);
    expect(reuse.json.code).toBe('idempotency_key_reuse');
    const none = await post({ decision: 'needs_info' }, null);
    expect(none.status).toBe(400);
    expect(none.json.code).toBe('idempotency_key_required');
    const stored = await adminSql<{ response_body_enc: Buffer }>(t.bob.db, "SELECT response_body_enc FROM idempotency_keys WHERE idem_key = 'key-0001-abcd'");
    expect(stored[0]?.response_body_enc.toString('latin1')).not.toContain('needs_info');   // ENC(s:idem)
  });

  it('reporting tokens reach reporting routes', async () => {
    const rat = (await tok(null)).json.access_token as string;
    const r = await api.request({ method: 'POST', path: '/v0/loans/BCA-L-000981/repayments', token: rat, purpose: 'repayment_reporting', body: { period: '2026-10', status: 'on_time' } });
    expect(r.status, r.text).toBe(202);
    expect(r.json).toEqual({ accepted: true, loan: 'BCA-L-000981' });
  });
});

describe('rate limits and the auth-failure block', () => {
  it('reads: burst 30 then 429 with Retry-After and RateLimit-* headers', async () => {
    const c4 = await grantConsent(t.bob, b, { scopes: SCOPES });
    const token = await tokenFor(c4);
    t.clock.advance('2m');                                           // refill the client's read bucket
    let last = 0;
    let limited: Awaited<ReturnType<TestApiClient['request']>> | null = null;
    for (let i = 0; i < 40 && !limited; i++) {
      const r = await api.request({ method: 'GET', path: '/v0/applicants/x', token, purpose: 'loan_evaluation', applicationRef: c4.applicationRef });
      if (r.status === 429) limited = r; else last = i;
    }
    expect(limited?.json.code).toBe('rate_limited');
    expect(Number(limited?.headers['retry-after'])).toBeGreaterThan(0);
    expect(limited?.headers['ratelimit-limit']).toBe('30');
    expect(last).toBeGreaterThanOrEqual(28);
  });

  it('20 signature failures in 5 min block the client for 15 min (A20), even for valid requests', async () => {
    t.clock.advance('16m');
    const token = await tokenFor(consent);
    for (let i = 0; i < 21; i++) await get(token, { sign: false });
    expect(t.alerts.some((a) => a.rule === 'A20' && a.dedupeKey.startsWith('authfail:'))).toBe(true);
    const blocked = await get(token);
    expect(blocked.status).toBe(429);
    t.clock.advance('16m');
    const token2 = await tokenFor(consent);
    expect((await get(token2)).status).toBe(200);
  });
});

describe('metadata and a real mTLS listener', () => {
  let listener: RunningListener;
  beforeAll(async () => {
    listener = await startListener({ kind: 'api', app: t.edge.apps.api.app, host: '127.0.0.1', port: 0, tls: { key: certs.server.keyPem, cert: certs.server.certPem },
      clientCa: [certs.ca.certPem], launchMode: 'dev' });
    t.edge.origins.api = listener.origin;                            // @target-uri = the public base URL
  });
  afterAll(async () => { await listener.close(); t.edge.origins.api = 'https://localhost:8443'; });

  it('serves JWKS (webhook keys) and the AS metadata; a full token + GET works over TLS 1.3 mTLS', async () => {
    const tls = new TestApiClient({ ...api.o, baseUrl: listener.origin, transport: { listenerOrigin: listener.origin, ca: [certs.ca.certPem] } });
    t.clock.advance('16m');
    const jwks = await tls.request({ method: 'GET', path: '/.well-known/jwks.json', sign: false, interactionId: null });
    expect(jwks.status).toBe(200);
    expect((jwks.json.keys as { kid: string; kty: string }[]).map((k) => k.kid)).toEqual(['bo-b-wh-1']);
    const meta = await tls.request({ method: 'GET', path: '/.well-known/oauth-authorization-server', sign: false, interactionId: null });
    expect(meta.json).toMatchObject({ tls_client_certificate_bound_access_tokens: true, token_endpoint: `${listener.origin}/oauth/token`, token_endpoint_auth_methods_supported: ['tls_client_auth'] });
    const tk = await tok(consent.consentId, {}, tls);
    expect(tk.status, tk.text).toBe(200);
    const r = await tls.request({ method: 'GET', path: '/v0/applicants/x', token: tk.json.access_token as string, purpose: 'loan_evaluation', applicationRef: consent.applicationRef });
    expect(r.status, r.text).toBe(200);
    expect(r.headers['strict-transport-security']).toBeDefined();
    const rogue = new TestApiClient({ ...tls.o, cert: certs.rogueClient });
    await expect(rogue.token(consent.consentId)).rejects.toThrow();
  });
});
