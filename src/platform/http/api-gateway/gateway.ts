// The lender API gateway (§6.3, §8): the api listener's chain per route -
//   interaction id → mtlsClient (x5t#S256 → api_client_certs, active, in validity) → ipAllowlist (socket address,
//   TRUST_PROXY_CIDRS only) → blocked-client check → httpSignature (RFC 9421, nonce store, active request_signing key
//   of THIS client) → rate limits (§8.7) → tokenGuard/consentGuard (E1: token, cnf, consent state read every time,
//   X-Purpose / X-Application-Ref, route scopes) → idempotency (POST) → handler with ApiContext.
// Plus POST /oauth/token (consent-bound / reporting tokens, cert-bound, 300 s) and the metadata routes.
// Failures are problem+json; denials are audited (category security), lender-auth failures feed A20.
import { randomBytes } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ScopeType } from '../../../contracts/vocab.ts';
import { ProblemError, type ProblemCode } from '../../../contracts/errors.ts';
import type { AccessTokenCtx, ApiClientCtx, ApiContext, ApiRouteDef, AppEnv } from '../../../contracts/http.ts';
import type { LenderReadCtx, ScopedDataProvider, ScopedSection } from '../../../contracts/module.ts';
import type { AlertService, Claims, ControlPlaneHandle, Logger, PlaneRegistry, PlatformServices, Tx } from '../../../contracts/platform.ts';
import type { ApplicantId, BorrowerId, ConsentId, LenderId, PlaneId, Uuid } from '../../../contracts/primitives.ts';
import { ROUTES } from '../../../contracts/routes.ts';
import type { Services } from '../../../contracts/services.ts';
import type { OutboundScope, PurposeCode, ScopeToken } from '../../../contracts/vocab.ts';
import type { PlatformAuditService } from '../../audit/service.ts';
import type { PlatformClock } from '../../clock/index.ts';
import type { PlatformFieldCrypto } from '../../crypto/field.ts';
import { sha256 } from '../../crypto/hash.ts';
import { ed25519PublicFromPem } from '../../crypto/ed25519.ts';
import { HTTPSIG_COMPONENTS, verifyHttpMessage } from '../../crypto/httpsig.ts';
import { isPgError, PG } from '../../db/errors.ts';
import { sql } from '../../db/sql.ts';
import type { PlatformIdService } from '../../ids/index.ts';
import { checkJsonLimits } from '../../validation/index.ts';
import { canonicalIp, clientIp, ipInAny } from '../../security/net.ts';
import { derThumbprintS256 } from '../../security/pki.ts';
import { RateLimitedError } from '../../security/rateLimit.ts';
import { API_GUARDS, type ApiGuards } from '../../auth/guards.ts';
import { createApp, type HttpApp } from '../app.ts';
import { connInfo, scratch, setScratch } from '../context.ts';
import { API_VERSION, problemResponse } from '../errors.tsx';
import { RouteRegistrationError } from '../inventory.ts';
import { mount } from '../routeBuilder.ts';
import { API_LIMITS, peekBucket, setBlock, takeBucket } from './buckets.ts';
import { assertApiRoutes } from './router.ts';

export const API_BODY_LIMIT = 65_536;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDEM_RE = /^[A-Za-z0-9-]{8,64}$/;
const OUTBOUND: ReadonlySet<string> = new Set(['identity:verified', 'income:verified', 'income:self_reported', 'obligations:self_reported',
  'obligations:verified', 'essentials:self_reported', 'business:self_reported', 'ceiling:derived', 'certificate:signed']);

export interface ApiGatewayDeps {
  control: ControlPlaneHandle;
  planes: PlaneRegistry;
  crypto: PlatformFieldCrypto;
  clock: PlatformClock;
  ids: PlatformIdService;
  audit: PlatformAuditService;
  log: Logger;
  alerts?: Pick<AlertService, 'raise'>;
  /** Public base URL of the api listener (RFC 9421 @target-uri, §8.5) and the web origin (verify_url). */
  origins: { api: string };
  launchMode: 'dev' | 'staging' | 'pilot';
  trustProxyCidrs: readonly string[];
  rootDir: string;
  /** Scoped-data providers by scope type (manifests' scopedDataProviders, E6). */
  provider?: (t: ScopeType) => ScopedDataProvider | undefined;
  /** platform + services for LenderReadCtx (assembled by createPlatform, stage A4). */
  readContext?: () => { platform: PlatformServices; services: Services };
}

interface ClientRow {
  id: Uuid; client_id: string; org_id: LenderId; plane: PlaneId; status: string; allowed_cidrs: string[]; rate_limit_read_rpm: number;
  rate_limit_write_rpm: number; token_ttl_s: number; cert_status: string; not_before: Date | null; not_after: Date | null;
}
interface TokenRow {
  token_id: Uuid; token_type: 'consent' | 'reporting'; api_client_id: Uuid; lender_id: LenderId; consent_id: ConsentId | null; scope_tokens: ScopeToken[];
  purpose_code: PurposeCode; application_ref: string | null; cnf_x5t_s256: string; issued_at: Date; expires_at: Date; revoked_at: Date | null;
  borrower_id: BorrowerId | null; consent_status: string | null; consent_expires_at: Date | null;
}

export interface ApiGateway {
  app: HttpApp;
  /** Registers the lender module's API routes (E2-validated; a bad declaration throws at boot). */
  register(routes: readonly ApiRouteDef[]): void;
  guards: ApiGuards;
}

const ctlClaims = (c: Context<AppEnv>, clientId?: string): Claims => ({ request_id: c.var.requestId, ...(clientId ? { api_client_id: clientId } : {}) });
const lenderClaims = (c: Context<AppEnv>, client: ApiClientCtx, consentId?: string | null): Claims => ({
  request_id: c.var.requestId, lender_id: client.lenderId, actor_type: 'api_client', actor_id: client.apiClientId, ...(consentId ? { consent_id: consentId } : {}),
});
const routeLabel = (path: string): string => path.replace(/^\//, '').replace(/[^A-Za-z0-9_.:/#-]/g, '_').slice(0, 80);

export function createApiGateway(d: ApiGatewayDeps): ApiGateway {
  const h = createApp({
    kind: 'api', launchMode: d.launchMode, https: true, origin: () => d.origins.api, plane: d.planes.webPlane().id, clock: d.clock, log: d.log,
    requestId: () => d.ids.requestId(), trustProxyCidrs: d.trustProxyCidrs, rootDir: d.rootDir, ...(d.alerts ? { alerts: d.alerts } : {}),
  });
  const now = () => d.clock.now();
  const locks = new Map<string, Promise<void>>();

  // ── shared steps ────────────────────────────────────────────────────────────────────────────
  const apiHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
    const iid = c.req.header('x-fapi-interaction-id');
    if (iid !== undefined) {
      if (!UUID_RE.test(iid)) throw new ProblemError('invalid_request', 'x-fapi-interaction-id must be a UUID.');
      setScratch(c, 'interactionId', iid.toLowerCase());
    }
    await next();
    c.res.headers.set('API-Version', API_VERSION);
    const i = scratch<string>(c, 'interactionId');
    if (i) c.res.headers.set('x-fapi-interaction-id', i);
  };
  h.app.use('*', apiHeaders);

  async function denyAudit(c: Context<AppEnv>, code: ProblemCode, client: ApiClientCtx | null, o: { borrowerId?: BorrowerId | null; consentId?: ConsentId | null; visible?: boolean } = {}): Promise<void> {
    try {
      const ev = {
        action: 'security.denied.lender' as const, outcome: 'denied' as const,
        actor: client ? { type: 'api_client' as const, id: client.apiClientId, orgId: client.lenderId, label: scratch<string>(c, 'lenderLabel') ?? 'Entidad (sistema)' } : { type: 'public' as const },
        details: { code, route: routeLabel(c.req.routePath || c.req.path), ...(client ? { api_client_id: client.apiClientId } : {}), ...(client?.actorRef ? { actor_ref: client.actorRef.replace(/[^A-Za-z0-9_.:/#-]/g, '_').slice(0, 64) } : {}) },
        ...(o.consentId ? { consentId: o.consentId } : {}),
      };
      if (o.borrowerId && client) {
        await d.audit.appendDetached(client.plane, { ...ev, subjectBorrowerId: o.borrowerId, visibleToBorrower: o.visible === true }, { requestId: c.var.requestId });
      } else {
        await d.audit.appendDetached('control', ev, { requestId: c.var.requestId });
      }
    } catch (e) {
      d.log.error('api.deny_audit_failed', { request_id: c.var.requestId, code }, e);
    }
  }

  /** Counts a lender-auth failure (token/signature/cert) and blocks the client after 20 in 5 min (A20). */
  async function authFailure(c: Context<AppEnv>, client: ApiClientCtx, code: ProblemCode): Promise<void> {
    const at = now();
    const blocked = await d.control.db.withRole('ctl_gateway', ctlClaims(c, client.apiClientId), async (tx) => {
      const f = await takeBucket(tx, `authfail:${client.apiClientId}`, API_LIMITS.authFailures.capacity, API_LIMITS.authFailures.capacity / API_LIMITS.authFailures.windowS, at);
      if (!f.allowed) { await setBlock(tx, `block:${client.apiClientId}`, API_LIMITS.authFailures.blockS, at); return true; }
      return false;
    });
    if (blocked) void d.alerts?.raise({ rule: 'A20', severity: 'high', dedupeKey: `authfail:${client.apiClientId}`, subject: { api_client_id: client.apiClientId, lender_id: client.lenderId, code } }).catch(() => {});
  }

  /** mTLS client + IP allowlist + block check. Sets c.var.apiClient. */
  const mtlsAndIp: MiddlewareHandler<AppEnv> = async (c, next) => {
    const ci = connInfo(c);
    if (!ci.peerCertificateDer) { await denyAudit(c, 'invalid_client', null); throw new ProblemError('invalid_client', 'A client certificate is required.'); }
    const x5t = derThumbprintS256(ci.peerCertificateDer);
    const at = now();
    const row = await d.control.db.withRole('ctl_gateway', ctlClaims(c), (tx) => tx.maybeOne<ClientRow>(sql`SELECT a.id, a.client_id, a.org_id, a.plane, a.status,
        a.allowed_cidrs, a.rate_limit_read_rpm, a.rate_limit_write_rpm, a.token_ttl_s, k.status AS cert_status, k.not_before, k.not_after
      FROM api_client_certs k JOIN api_clients a ON a.id = k.api_client_id WHERE k.x5t_s256 = ${x5t}`));
    if (!row || row.status !== 'active' || row.cert_status !== 'active' || (row.not_before && row.not_before > at) || (row.not_after && row.not_after <= at)) {
      await denyAudit(c, 'invalid_client', null);
      throw new ProblemError('invalid_client', 'The client certificate is not registered or not active.');
    }
    const actorRef = c.req.header('x-actor-ref');
    const client: ApiClientCtx = { apiClientId: row.id, clientId: row.client_id, lenderId: row.org_id, plane: row.plane, x5tS256: x5t, keyId: '',
      actorRef: actorRef && actorRef.length <= 64 && /^[\x20-\x7e]+$/.test(actorRef) ? actorRef : null };
    setScratch(c, 'clientRow', row);
    const ip = canonicalIp(clientIp(ci.remoteAddress, c.req.header('x-forwarded-for'), d.trustProxyCidrs)) ?? '0.0.0.0';
    if (!ipInAny(ip, row.allowed_cidrs)) {
      await denyAudit(c, 'ip_not_allowed', client);
      void d.alerts?.raise({ rule: 'A20', severity: 'high', dedupeKey: `ip:${row.id}`, subject: { api_client_id: row.id, lender_id: row.org_id, code: 'ip_not_allowed' } }).catch(() => {});
      throw new ProblemError('ip_not_allowed', 'The request comes from an address outside the allowlist.');
    }
    const block = await d.control.db.withRole('ctl_gateway', ctlClaims(c, row.id), (tx) => peekBucket(tx, `block:${row.id}`, at));
    if (block && block.tokens < 1) throw new RateLimitedError(Math.ceil((1 - block.tokens) * API_LIMITS.authFailures.blockS));
    c.set('apiClient', client);
    await next();
  };

  /** RFC 9421 verification in the §8.5 order with the nonce store; sets apiClient.keyId. */
  const signature = (components: readonly string[]): MiddlewareHandler<AppEnv> => async (c, next) => {
    const client = c.var.apiClient as ApiClientCtx;
    const raw = c.req.method === 'POST' ? new Uint8Array(await c.req.arrayBuffer()) : undefined;
    const headers: Record<string, string> = {};
    c.req.raw.headers.forEach((v, k) => { headers[k] = v; });
    const url = new URL(c.req.url);
    const r = await verifyHttpMessage({ method: c.req.method, targetUri: `${d.origins.api}${url.pathname}${url.search}`, headers }, {
      required: components, now: now(), ...(raw ? { body: raw } : {}),
      consumeNonce: async (_keyId, nonce) => {
        try {
          await d.control.db.withRole('ctl_gateway', ctlClaims(c, client.apiClientId), (tx) =>
            tx.execute(sql`INSERT INTO api_nonces (api_client_id, nonce, seen_at) VALUES (${client.apiClientId}, ${nonce}, ${now()})`));
          return true;
        } catch (e) {
          if (isPgError(e) && e.code === PG.uniqueViolation) return false;
          throw e;
        }
      },
      resolveKey: async (keyId) => {
        const k = await d.control.db.withRole('ctl_gateway', ctlClaims(c, client.apiClientId), (tx) => tx.maybeOne<{ public_key_pem: string }>(
          sql`SELECT public_key_pem FROM api_client_keys WHERE kid = ${keyId} AND api_client_id = ${client.apiClientId} AND usage = 'request_signing' AND status = 'active'`));
        if (!k) return null;
        try { return ed25519PublicFromPem(k.public_key_pem); } catch { return null; }
      },
    });
    if (!r.ok) {
      await authFailure(c, client, r.code);
      await denyAudit(c, r.code, client);
      throw new ProblemError(r.code, r.code === 'replay_detected' ? 'The signature nonce was already used.' : r.code === 'signature_expired'
        ? 'The signature is outside the allowed time window.' : 'The request signature does not verify.');
    }
    c.set('apiClient', { ...client, keyId: r.keyId });
    await next();
  };

  /** Per-client buckets (§8.7). */
  const clientRate = (kind: 'token' | 'read' | 'write'): MiddlewareHandler<AppEnv> => async (c, next) => {
    const client = c.var.apiClient as ApiClientCtx;
    const row = scratch<ClientRow>(c, 'clientRow') as ClientRow;
    const [cap, perSec] = kind === 'token' ? [API_LIMITS.token.capacity, API_LIMITS.token.perMin / 60]
      : kind === 'read' ? [API_LIMITS.readBurst, row.rate_limit_read_rpm / 60] : [API_LIMITS.writeBurst, row.rate_limit_write_rpm / 60];
    const r = await d.control.db.withRole('ctl_gateway', ctlClaims(c, client.apiClientId), (tx) => takeBucket(tx, `${kind}:${client.apiClientId}`, cap, perSec, now()));
    if (!r.allowed) throw new RateLimitedError(r.retryAfterS, { limit: r.limit, remaining: r.remaining, resetS: r.resetS });
    setScratch(c, 'rate', r);
    await next();
    c.res.headers.set('RateLimit-Limit', String(r.limit));
    c.res.headers.set('RateLimit-Remaining', String(r.remaining));
    c.res.headers.set('RateLimit-Reset', String(r.resetS));
  };

  /** E1: token exists, unexpired, cert-bound, consent active ∧ unexpired (read now), purpose + application, scopes. */
  const consentGuard = (route: ApiRouteDef): MiddlewareHandler<AppEnv> => async (c, next) => {
    const client = c.var.apiClient as ApiClientCtx;
    const auth = c.req.header('authorization') ?? '';
    const m = /^Bearer ((?:cat|rat)_[A-Za-z0-9_-]{43})$/.exec(auth);
    const fail = async (code: ProblemCode, detail: string, o: { borrowerId?: BorrowerId | null; consentId?: ConsentId | null; visible?: boolean; count?: boolean } = {}): Promise<never> => {
      if (o.count) await authFailure(c, client, code);
      await denyAudit(c, code, client, o);
      throw new ProblemError(code, detail);
    };
    if (!m) return fail('invalid_token', 'A bearer token is required.', { count: true });
    const t = await d.planes.get(client.plane).db.withRole('app_lender', lenderClaims(c, client), (tx) => tx.maybeOne<TokenRow>(sql`SELECT token_id, token_type,
        api_client_id, lender_id, consent_id, scope_tokens, purpose_code, application_ref, cnf_x5t_s256, issued_at, expires_at, revoked_at, borrower_id,
        consent_status, consent_expires_at FROM token_lookup(${sha256(m[1] as string)})`));
    if (!t) return fail('invalid_token', 'The token is unknown.', { count: true });
    const at = now();
    if (t.cnf_x5t_s256 !== client.x5tS256) return fail('cert_mismatch', 'The token is bound to another client certificate.', { count: true });
    if (t.expires_at <= at) return fail('token_expired', 'The token expired.', { count: true });
    const wanted = route.auth === 'reporting' ? 'reporting' : 'consent';
    if (t.token_type !== wanted) return fail('scope_not_granted', 'This token type cannot call this route.');
    if (t.token_type === 'consent') {
      const ids = { borrowerId: t.borrower_id, consentId: t.consent_id };
      if (t.consent_status === 'revoked') return fail('consent_revoked', 'The borrower revoked this consent.', { ...ids, visible: true });
      if (t.consent_status === 'completed') return fail('consent_completed', 'The consent ended with a final decision.', ids);
      if (t.consent_status === 'expired' || !t.consent_expires_at || t.consent_expires_at <= at) return fail('consent_expired', 'The consent expired.', { ...ids, visible: true });
      if (t.consent_status !== 'active' || t.revoked_at) return fail('consent_revoked', 'The consent is no longer active.', ids);
    }
    const purpose = c.req.header('x-purpose');
    if (!purpose) throw new ProblemError('invalid_request', 'X-Purpose is required.');
    if (purpose !== t.purpose_code || route.purpose !== t.purpose_code) return fail('purpose_mismatch', 'X-Purpose does not match the token.', { borrowerId: t.borrower_id, consentId: t.consent_id });
    const appRef = c.req.header('x-application-ref');
    if (t.token_type === 'consent') {
      if (!appRef) throw new ProblemError('invalid_request', 'X-Application-Ref is required.');
      if (appRef !== t.application_ref) return fail('application_mismatch', 'X-Application-Ref does not match the token.', { borrowerId: t.borrower_id, consentId: t.consent_id });
    }
    const outbound = t.scope_tokens.filter((s) => OUTBOUND.has(s));
    const ok = route.scopes === 'any-granted' ? outbound.length > 0 : (route.scopes ?? []).every((s) => t.scope_tokens.includes(s));
    if (!ok) return fail('scope_not_granted', 'The token does not grant the scope this route needs.', { borrowerId: t.borrower_id, consentId: t.consent_id });
    const token: AccessTokenCtx = { tokenId: t.token_id, type: t.token_type, consentId: t.consent_id, scopes: t.scope_tokens, purpose: t.purpose_code,
      applicationRef: t.application_ref, expiresAt: t.expires_at };
    c.set('token', token);
    setScratch(c, 'tokenBorrower', t.borrower_id);
    if (t.consent_id && route.method === 'GET') {
      const r = await d.control.db.withRole('ctl_gateway', ctlClaims(c, client.apiClientId), (tx) => takeBucket(tx, `consent:${t.consent_id}`, API_LIMITS.perConsentPerHour, API_LIMITS.perConsentPerHour / 3600, at));
      if (!r.allowed) throw new RateLimitedError(r.retryAfterS, { limit: r.limit, remaining: r.remaining, resetS: r.resetS });
    }
    await next();
  };

  function apiContext(c: Context<AppEnv>, route: ApiRouteDef, body: unknown): ApiContext {
    const client = c.var.apiClient as ApiClientCtx;
    const token = c.var.token as AccessTokenCtx;
    const borrowerId = scratch<BorrowerId | null>(c, 'tokenBorrower') ?? null;
    const plane = d.planes.get(client.plane);
    const label = async (tx: Tx): Promise<string> => {
      const g = await tx.maybeOne<{ display_name: string }>(sql`SELECT display_name FROM grantees WHERE lender_id = ${client.lenderId}`);
      return `${g?.display_name ?? 'Entidad'} (sistema)`;
    };
    return {
      c, client, token, purpose: token.purpose, applicationRef: token.applicationRef, interactionId: scratch<string>(c, 'interactionId') ?? '',
      idempotencyKey: c.req.header('idempotency-key') ?? null,
      params: c.req.param() as Record<string, string>, query: c.req.query(), body,
      tx: (fn) => plane.db.withRole('app_lender', lenderClaims(c, client, token.consentId), fn),
      async recordAccess(tx, action, scopes, resource) {
        if (!borrowerId || !token.consentId) throw new ProblemError('consent_required');
        return d.audit.recordDataAccess(tx, {
          action, outcome: 'success', actor: { type: 'api_client', id: client.apiClientId, orgId: client.lenderId, label: await label(tx) },
          subjectBorrowerId: borrowerId, consentId: token.consentId, purposeCode: token.purpose, dataScopes: [...scopes], visibleToBorrower: true,
          ...(resource ? { resource } : {}),
          ...(client.actorRef ? { details: { actor_ref: client.actorRef.replace(/[^A-Za-z0-9_.:/#-]/g, '_').slice(0, 64) } } : {}),
        });
      },
      async readSections(tx, scopes, query) {
        if (!borrowerId || !token.consentId) throw new ProblemError('consent_required');
        const allowed = scopes.filter((s) => token.scopes.includes(s));
        const types = [...new Set(allowed.map((s) => s.split(':')[0] as ScopeType))];
        const extras = d.readContext?.();
        const out: ScopedSection[] = [];
        for (const type of types) {
          const p = d.provider?.(type);
          if (!p) continue;
          if (!extras) throw new RouteRegistrationError('readSections needs the platform read context (stage A4)');
          const ctx: LenderReadCtx = {
            tx, lenderId: client.lenderId, consentId: token.consentId, borrowerId, applicantId: d.ids.applicantId(client.lenderId, borrowerId) as ApplicantId,
            scopes: allowed.filter((s) => s.startsWith(`${type}:`)) as OutboundScope[], channel: 'api', query: query ?? {}, platform: extras.platform, services: extras.services,
          };
          const s = await p.read(ctx);
          if (s) out.push(s);
        }
        return out;
      },
    };
  }

  /** Idempotency (§8.8) around the handler: replay, reuse refusal, store. */
  async function withIdempotency(c: Context<AppEnv>, run: () => Promise<Response>): Promise<Response> {
    const key = c.req.header('idempotency-key');
    if (!key) throw new ProblemError('idempotency_key_required', 'Idempotency-Key is required on every POST.');
    if (!IDEM_RE.test(key)) throw new ProblemError('invalid_request', 'Idempotency-Key must be 8-64 characters [A-Za-z0-9-].');
    const client = c.var.apiClient as ApiClientCtx;
    const plane = d.planes.get(client.plane);
    const lockKey = `${client.apiClientId}:${key}`;
    while (locks.has(lockKey)) await locks.get(lockKey);
    let release = (): void => {};
    locks.set(lockKey, new Promise<void>((r) => { release = r; }));
    try {
      const path = new URL(c.req.url).pathname;
      const hash = sha256(`${c.req.method}\n${path}\n${c.req.header('content-digest') ?? ''}`);
      const ref = { table: 'idempotency_keys', column: 'response_body_enc', rowId: lockKey, owner: { system: 'idem' as const } };
      const hit = await plane.db.withRole('app_lender', lenderClaims(c, client), async (tx) => {
        const r = await tx.one<{ hit: boolean; hash_match: boolean; status_code: number | null; response_body_enc: Buffer | null }>(
          sql`SELECT hit, hash_match, status_code, response_body_enc FROM idem_lookup(${key}, ${c.req.method}, ${path}, ${hash})`);
        if (!r.hit) return null;
        if (!r.hash_match) return { reuse: true as const };
        const stored = r.response_body_enc ? await d.crypto.open<{ body: string; type: string }>(tx, ref, r.response_body_enc) : { body: '', type: 'application/json' };
        return { reuse: false as const, status: r.status_code ?? 200, stored };
      });
      if (hit?.reuse) throw new ProblemError('idempotency_key_reuse', 'This Idempotency-Key was used for another request.');
      if (hit) {
        return new Response(hit.stored.body, { status: hit.status, headers: { 'content-type': hit.stored.type, 'idempotent-replayed': 'true' } });
      }
      const res = await run();
      if (res.status < 500 && res.status !== 429) {
        const text = await res.clone().text();
        const type = res.headers.get('content-type') ?? 'application/json';
        await plane.db.withRole('app_lender', lenderClaims(c, client), async (tx) => {
          const enc = await d.crypto.seal(tx, ref, { body: text, type });
          await tx.one(sql`SELECT idem_store(${key}, ${c.req.method}, ${path}, ${hash}, ${res.status}::int, ${enc}) AS ok`);
        });
      }
      return res;
    } finally {
      locks.delete(lockKey);
      release();
    }
  }

  const routeHandler = (route: ApiRouteDef): MiddlewareHandler<AppEnv> => async (c) => {
    let body: unknown;
    if (route.method === 'POST') {
      const type = (c.req.header('content-type') ?? '').toLowerCase();
      if (!type.startsWith('application/json')) throw new ProblemError('invalid_request', 'The body must be application/json.');
      try { body = JSON.parse(Buffer.from(await c.req.arrayBuffer()).toString('utf8')); } catch { throw new ProblemError('invalid_request', 'The body is not valid JSON.'); }
      try { checkJsonLimits(body); } catch { throw new ProblemError('invalid_request', 'The JSON body is too deep or too long.'); }
    }
    const run = async (): Promise<Response> => {
      const result = await route.handler(apiContext(c, route, body));
      if ('problem' in result) return problemResponse(c, result.problem, { status: result.status, ...(result.detail ? { detail: result.detail } : {}) });
      const res = c.json(result.body as object, result.status);
      for (const [k, v] of Object.entries(result.headers ?? {})) res.headers.set(k, v);
      return res;
    };
    return route.idempotent ? withIdempotency(c, run) : run();
  };

  const requireInteraction: MiddlewareHandler<AppEnv> = async (c, next) => {
    if (!scratch<string>(c, 'interactionId')) throw new ProblemError('invalid_request', 'x-fapi-interaction-id is required.');
    await next();
  };

  // ── /oauth/token (§8.2) ───────────────────────────────────────────────────────────────────────
  const tokenError = (c: Context<AppEnv>, status: number, error: string): Response =>
    new Response(JSON.stringify({ error, code: error }), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', pragma: 'no-cache', 'api-version': API_VERSION } });

  h.inventory.add({ app: 'api', method: 'POST', path: ROUTES.api.token.path, owner: 'foundation', guard: 'api', api: { auth: 'token_endpoint', dataAccess: false } });
  mount(h.app, 'POST', ROUTES.api.token.path, [bodyLimit({ maxSize: 16_384, onError: () => { throw new ProblemError('invalid_request'); } }), mtlsAndIp, clientRate('token'), async (c) => {
    const client = c.var.apiClient as ApiClientCtx;
    const row = scratch<ClientRow>(c, 'clientRow') as ClientRow;
    if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/x-www-form-urlencoded')) return tokenError(c, 400, 'invalid_request');
    const form = await c.req.parseBody();
    const f = (k: string): string => (typeof form[k] === 'string' ? (form[k] as string) : '');
    if (f('grant_type') !== 'client_credentials') return tokenError(c, 400, 'invalid_request');
    if (f('client_id') !== client.clientId) { await authFailure(c, client, 'invalid_client'); return tokenError(c, 401, 'invalid_client'); }
    let details: unknown;
    try { details = JSON.parse(f('authorization_details')); } catch { return tokenError(c, 400, 'invalid_request'); }
    const det = Array.isArray(details) && details.length === 1 ? details[0] as { type?: unknown; consent_id?: unknown } : null;
    if (!det || (det.type !== 'perfilalto_consent' && det.type !== 'perfilalto_reporting')) return tokenError(c, 400, 'invalid_request');
    const requested = f('scope').trim() ? f('scope').trim().split(/\s+/) : null;
    const plane = d.planes.get(client.plane);
    const tokenValue = `${det.type === 'perfilalto_consent' ? 'cat' : 'rat'}_${randomBytes(32).toString('base64url')}`;
    const at = now();
    const result = await plane.db.withRole('app_lender', lenderClaims(c, client), async (tx) => {
      if (det.type === 'perfilalto_reporting') {
        if (requested && (requested.length !== 1 || requested[0] !== 'repayments:report')) return { error: 'invalid_scope' as const };
        const r = await tx.one<{ token_id: Uuid; expires_at: Date }>(sql`SELECT token_id, expires_at FROM token_issue(${{
          id: d.ids.uuid(), token_hash: sha256(tokenValue).toString('hex'), token_type: 'reporting', consent_id: null, scope_tokens: ['repayments:report'],
          purpose_code: 'repayment_reporting', application_ref: null, cnf_x5t_s256: client.x5tS256, ttl_s: row.token_ttl_s }}::jsonb)`);
        return { expiresAt: r.expires_at, scopes: ['repayments:report'], details: [{ type: 'perfilalto_reporting' }] };
      }
      const consentId = typeof det.consent_id === 'string' && UUID_RE.test(det.consent_id) ? det.consent_id.toLowerCase() : null;
      if (!consentId) return { error: 'invalid_grant' as const };
      const s = await tx.maybeOne<{ borrower_id: BorrowerId; status: string; expires_at: Date; purpose_code: PurposeCode; application_ref: string | null; scope_tokens: ScopeToken[] }>(
        sql`SELECT borrower_id, status, expires_at, purpose_code, application_ref, scope_tokens FROM consent_state WHERE consent_id = ${consentId} AND lender_id = ${client.lenderId}`);
      if (!s || s.status !== 'active' || s.expires_at <= at || (s.purpose_code !== 'loan_evaluation' && s.purpose_code !== 'rebuild_referral')) return { error: 'invalid_grant' as const };
      const scopes = requested ?? s.scope_tokens;
      if (!scopes.every((x) => s.scope_tokens.includes(x as ScopeToken))) return { error: 'invalid_scope' as const };
      const r = await tx.one<{ token_id: Uuid; expires_at: Date }>(sql`SELECT token_id, expires_at FROM token_issue(${{
        id: d.ids.uuid(), token_hash: sha256(tokenValue).toString('hex'), token_type: 'consent', consent_id: consentId, scope_tokens: [...scopes].sort(),
        purpose_code: s.purpose_code, application_ref: s.application_ref, cnf_x5t_s256: client.x5tS256, ttl_s: row.token_ttl_s }}::jsonb)`);
      return {
        expiresAt: r.expires_at, scopes: [...scopes].sort(),
        details: [{ type: 'perfilalto_consent', consent_id: consentId, applicant_id: d.ids.applicantId(client.lenderId, s.borrower_id), application_ref: s.application_ref,
          purpose: s.purpose_code, consent_expires_at: s.expires_at.toISOString() }],
      };
    });
    if ('error' in result) {
      await denyAudit(c, result.error === 'invalid_scope' ? 'invalid_scope' : 'invalid_grant', client);
      return tokenError(c, 400, result.error as string);
    }
    const expiresIn = Math.max(1, Math.floor((result.expiresAt.getTime() - at.getTime()) / 1000));
    return new Response(JSON.stringify({ access_token: tokenValue, token_type: 'Bearer', expires_in: expiresIn, scope: result.scopes.join(' '),
      authorization_details: result.details, cnf: { 'x5t#S256': client.x5tS256 } }), {
      status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', pragma: 'no-cache' },
    });
  }]);

  // ── metadata (§8.15): JWKS of the webhook keys, AS metadata (still mTLS at the TLS layer) ──────
  h.inventory.add({ app: 'api', method: 'GET', path: ROUTES.api.jwks.path, owner: 'foundation', guard: 'api', api: { auth: 'public_metadata', dataAccess: false } });
  h.app.get(ROUTES.api.jwks.path, (c) => {
    const keys = d.planes.enabled().flatMap((p) => d.planes.get(p).kms.publicJwks().keys.filter((k) => k.kid.includes('-wh-')));
    return c.json({ keys });
  });
  h.inventory.add({ app: 'api', method: 'GET', path: ROUTES.api.asMetadata.path, owner: 'foundation', guard: 'api', api: { auth: 'public_metadata', dataAccess: false } });
  h.app.get(ROUTES.api.asMetadata.path, (c) => c.json({
    issuer: d.origins.api, token_endpoint: `${d.origins.api}${ROUTES.api.token.path}`, jwks_uri: `${d.origins.api}${ROUTES.api.jwks.path}`,
    grant_types_supported: ['client_credentials'], token_endpoint_auth_methods_supported: ['tls_client_auth'], tls_client_certificate_bound_access_tokens: true,
    authorization_details_types_supported: ['perfilalto_consent', 'perfilalto_reporting'], response_types_supported: [],
  }));

  const registered = new Set<string>();
  return {
    app: h,
    guards: { requireApiClient: () => mtlsAndIp },
    register(routes) {
      assertApiRoutes(routes);
      for (const route of routes) {
        const key = `${route.method} ${route.path}`;
        if (registered.has(key)) throw new RouteRegistrationError(`duplicate api route ${key}`);
        registered.add(key);
        h.inventory.add({ app: 'api', method: route.method, path: route.path, owner: 'lender', guard: 'api',
          api: { auth: route.auth, ...(route.purpose ? { purpose: route.purpose } : {}), ...(route.scopes ? { scopes: route.scopes } : {}), dataAccess: route.dataAccess,
            ...(route.idempotent !== undefined ? { idempotent: route.idempotent } : {}) } });
        const chain: MiddlewareHandler<AppEnv>[] = [
          bodyLimit({ maxSize: route.bodyLimitBytes ?? API_BODY_LIMIT, onError: () => { throw new ProblemError('invalid_request', 'The body is too large.'); } }),
          requireInteraction, mtlsAndIp,
          signature(route.method === 'POST' ? HTTPSIG_COMPONENTS.post : HTTPSIG_COMPONENTS.get),
          clientRate(route.method === 'POST' ? 'write' : 'read'),
          consentGuard(route),
          async (c, next) => { setScratch(c, API_GUARDS, { requireApiClient: () => mtlsAndIp }); await next(); },
          routeHandler(route),
        ];
        mount(h.app, route.method, route.path, chain);
      }
    },
  };
}
