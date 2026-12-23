// Error handling (§19.7, §8.10): no stack traces, no internals. Pages get the Spanish status copy (403 and 404 share
// one page and one status, so missing and unauthorized objects look the same), 401 redirects to the listener's
// login with a validated `next`, the API gets RFC 9457 problem+json, and JSON-polling requests get a small JSON
// body. err.message / err.stack / SQL text are never serialized; unknown errors are logged with the request id.
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { AppError, IntegrityError, PROBLEM_STATUS, ProblemError, type ProblemCode } from '../../contracts/errors.ts';
import type { AppEnv, AppKind } from '../../contracts/http.ts';
import type { AlertService, Logger } from '../../contracts/platform.ts';
import { messageEs, STATUS_PAGE_ES } from '../i18n/es.ts';
import { ValidationError } from '../validation/index.ts';
import { RateLimitedError } from '../security/rateLimit.ts';
import { scratch } from './context.ts';
import { StatusView, renderPage } from './views.tsx';
import { LayoutFor } from '../ui/layouts.tsx';

export const API_VERSION = '0.1.0';
export const PROBLEM_TYPE_BASE = 'https://api.perfilalto.example/errors/';

const PROBLEM_TITLES: Partial<Record<ProblemCode, string>> = {
  invalid_request: 'Invalid request', invalid_client: 'Invalid client', invalid_grant: 'Invalid grant', invalid_scope: 'Invalid scope',
  invalid_token: 'Invalid token', token_expired: 'Token expired', cert_mismatch: 'Certificate mismatch',
  consent_required: 'Consent required', consent_revoked: 'Consent revoked', consent_expired: 'Consent expired',
  consent_completed: 'Consent completed', scope_not_granted: 'Scope not granted', purpose_mismatch: 'Purpose mismatch',
  application_mismatch: 'Application mismatch', ip_not_allowed: 'IP not allowed', signature_invalid: 'Signature invalid',
  signature_expired: 'Signature expired', replay_detected: 'Replay detected', rate_limited: 'Rate limited',
  idempotency_key_required: 'Idempotency key required', idempotency_key_reuse: 'Idempotency key reuse',
  reporting_not_authorized: 'Reporting not authorized', loan_not_found: 'Loan not found', period_already_reported: 'Period already reported',
  no_active_certificate: 'No active certificate', not_found: 'Not found', internal_error: 'Internal error',
};

/** Problem details body (§8.10). `detail` is a fixed English sentence chosen by the code, never an error message. */
export function problemBody(code: ProblemCode, o: { status?: number; detail?: string; interactionId?: string | null; requestId?: string }): Record<string, unknown> {
  return {
    type: `${PROBLEM_TYPE_BASE}${code}`, title: PROBLEM_TITLES[code] ?? code, status: o.status ?? PROBLEM_STATUS[code], code,
    ...(o.detail ? { detail: o.detail } : {}),
    ...(o.interactionId ? { interaction_id: o.interactionId } : {}),
    ...(o.requestId ? { request_id: o.requestId } : {}),
  };
}

export function problemResponse(c: Context<AppEnv>, code: ProblemCode, o: { status?: number; detail?: string; headers?: Record<string, string> } = {}): Response {
  const status = o.status ?? PROBLEM_STATUS[code];
  const body = problemBody(code, { status, ...(o.detail ? { detail: o.detail } : {}), interactionId: scratch<string>(c, 'interactionId') ?? null, requestId: c.var.requestId });
  const headers: Record<string, string> = { 'content-type': 'application/problem+json', 'api-version': API_VERSION, ...(o.headers ?? {}) };
  const iid = scratch<string>(c, 'interactionId');
  if (iid) headers['x-fapi-interaction-id'] = iid;
  return new Response(JSON.stringify(body), { status, headers });
}

export interface ErrorHandlerOptions {
  kind: AppKind;
  log: Logger;
  synthetic: boolean;
  alerts?: Pick<AlertService, 'raise'>;
  /** Login path of this listener (401 redirect target). */
  loginPath?: string;
  /** Which `next` values may be carried through login (no open redirects). */
  nextPattern?: RegExp;
  /** Home link on status pages ('/' on web, '/p/inicio' on partner, '/c/inicio' on console). */
  homePath?: string;
}

interface Classified { status: number; code: string; messageKey: string; retryAfterS?: number; problem?: ProblemCode; detail?: string; known: boolean }

function classify(err: unknown): Classified {
  if (err instanceof ProblemError) {
    return { status: err.httpStatus, code: err.problem, messageKey: err.userMessageKey, problem: err.problem, known: true,
      ...(err.problemDetail ? { detail: err.problemDetail } : {}) };
  }
  if (err instanceof RateLimitedError) return { status: 429, code: 'rate_limited', messageKey: 'err.rate_limited', retryAfterS: err.retryAfterS, known: true };
  if (err instanceof AppError) return { status: err.httpStatus, code: err.code, messageKey: err.userMessageKey, known: true };
  if (err instanceof HTTPException) {
    const status = err.status;
    const code = status === 413 ? 'payload_too_large' : status === 404 ? 'not_found' : status === 429 ? 'rate_limited' : status < 500 ? 'validation.failed' : 'internal';
    return { status, code, messageKey: `err.${code}`, known: status < 500 };
  }
  return { status: 500, code: 'internal', messageKey: 'err.internal', known: false };
}

function apiProblemFor(k: Classified): ProblemCode {
  if (k.problem) return k.problem;
  if (k.status === 429) return 'rate_limited';
  if (k.status === 404 || k.status === 403) return 'not_found';
  if (k.status === 401) return 'invalid_token';
  if (k.status >= 400 && k.status < 500) return 'invalid_request';
  return 'internal_error';
}

const wantsJson = (c: Context<AppEnv>): boolean => {
  const accept = (c.req.header('accept') ?? '').toLowerCase();
  return accept.includes('application/json') && !accept.includes('text/html');
};

/** The app.onError handler of one listener. */
export function createErrorHandler(o: ErrorHandlerOptions): (err: Error, c: Context<AppEnv>) => Promise<Response> {
  return async (err, c) => {
    const k = classify(err);
    const requestId = c.var.requestId;
    if (!k.known || k.status >= 500) {
      o.log.error('http.error', { request_id: requestId, app: o.kind, route: c.req.routePath, status: k.status, error: err instanceof Error ? err.name : 'unknown' }, err);
    }
    if (err instanceof IntegrityError && o.alerts) {
      await o.alerts.raise({ rule: 'A13', severity: 'critical', dedupeKey: `integrity:${requestId}`, subject: { request_id: String(requestId), app: o.kind } }).catch(() => {});
    }
    const retry: Record<string, string> = k.retryAfterS ? { 'retry-after': String(k.retryAfterS) } : {};
    if (err instanceof RateLimitedError && err.limit) {
      retry['ratelimit-limit'] = String(err.limit.limit);
      retry['ratelimit-remaining'] = String(err.limit.remaining);
      retry['ratelimit-reset'] = String(err.limit.resetS);
    }

    if (o.kind === 'api') {
      const code = apiProblemFor(k);
      const status = k.problem ? k.status : code === 'not_found' ? 404 : k.status >= 500 ? 500 : k.status;
      return problemResponse(c, code, { status, ...(k.detail ? { detail: k.detail } : {}), headers: retry });
    }

    // 401: back to login with a validated `next`
    if (k.status === 401 && o.loginPath) {
      const fresh = k.code === 'auth.fresh_assertion_required';
      const path = c.req.path + (c.req.url.includes('?') ? `?${c.req.url.split('?')[1] ?? ''}` : '');
      const nextOk = (o.nextPattern ?? /^\/[A-Za-z0-9/_-]*$/).test(c.req.path) && path.length <= 512 && c.req.method === 'GET';
      const q = new URLSearchParams();
      if (fresh) q.set('reauth', '1');
      if (nextOk) q.set('next', c.req.path);
      const qs = q.toString();
      if (wantsJson(c)) return c.json({ error: k.code, message: messageEs(k.messageKey), request_id: requestId }, 401);
      return c.redirect(`${o.loginPath}${qs ? `?${qs}` : ''}`, c.req.method === 'GET' ? 302 : 303);
    }

    // 403/404: one page and one status (no existence leak); CSRF and consent refusals keep their own message
    let status = k.status;
    let message: string;
    const ownMessage = status === 403 && (k.code === 'csrf.invalid' || k.code.startsWith('consent.') || k.code.startsWith('auth.') || k.code.startsWith('stepup.'));
    if ((status === 403 || status === 404) && !ownMessage) { status = 404; message = STATUS_PAGE_ES[404]; }
    else if (status >= 500) { status = 500; message = STATUS_PAGE_ES[500]; }
    else if (status === 400 || status === 405 || status === 414 || status === 431) message = k.code === 'validation.failed' ? STATUS_PAGE_ES[400] : messageEs(k.messageKey);
    else if (status === 409) message = STATUS_PAGE_ES[409];
    else if (status === 413) message = STATUS_PAGE_ES[413];
    else if (status === 429) message = STATUS_PAGE_ES[429];
    else message = messageEs(k.messageKey);
    if (err instanceof ValidationError) message = STATUS_PAGE_ES[400];

    if (wantsJson(c)) {
      const res = c.json({ error: status === 404 ? 'not_found' : k.code, message, request_id: requestId }, status as 400);
      for (const [h, v] of Object.entries(retry)) res.headers.set(h, v);
      return res;
    }
    const res = await renderPage(c, (
      <LayoutFor c={c} title={message} bare>
        <StatusView message={message} {...(status >= 500 ? { requestId: String(requestId) } : {})} homeHref={o.homePath ?? '/'} />
      </LayoutFor>
    ), status);
    for (const [h, v] of Object.entries(retry)) res.headers.set(h, v);
    return res;
  };
}
