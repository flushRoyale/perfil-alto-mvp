// waf-lite (§24.1 item 10): cheap structural checks before any routing work - method allowlist, URL and header
// size, encoded path traversal, NUL/control characters, too many query parameters, and obvious script injection in
// the query string. It is a second line only: validation (§19.4) and output encoding (§19.5) are the real defenses.
import type { MiddlewareHandler } from 'hono';
import { AppError } from '../../contracts/errors.ts';
import type { AppEnv } from '../../contracts/http.ts';

export class WafRejectedError extends AppError {
  constructor(readonly rule: string, status = 400) {
    super('validation.failed', status, 'err.validation.failed', { rule });
    this.name = 'WafRejectedError';
  }
}

export const WAF_LIMITS = { maxUrl: 2048, maxHeaders: 100, maxHeaderBytes: 16_384, maxQueryParams: 50 } as const;
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const BAD_PATH = /(?:^|\/)\.\.?(?:\/|$)|%2e%2e|%2f|%5c|%00|\\|\/\//i;
const CONTROL = /[\u0000-\u001f\u007f]/;
const SCRIPTY = /<\s*script|javascript:|on(?:error|load)\s*=|<\s*iframe/i;

/** Returns the rule name a request breaks, or null. Pure (unit-tested). */
export function wafProblem(req: { method: string; url: string; headers: Headers }): { rule: string; status: number } | null {
  if (!METHODS.has(req.method.toUpperCase())) return { rule: 'method', status: 405 };
  if (req.url.length > WAF_LIMITS.maxUrl) return { rule: 'url_length', status: 414 };
  let u: URL;
  try { u = new URL(req.url); } catch { return { rule: 'url', status: 400 }; }
  const rawPath = req.url.slice(req.url.indexOf(u.host) + u.host.length).split('?')[0] ?? '';
  if (BAD_PATH.test(rawPath)) return { rule: 'path', status: 400 };
  let decodedPath: string;
  try { decodedPath = decodeURIComponent(u.pathname); } catch { return { rule: 'path_encoding', status: 400 }; }
  if (CONTROL.test(decodedPath)) return { rule: 'path_control', status: 400 };
  let n = 0;
  for (const [k, v] of u.searchParams) {
    if (++n > WAF_LIMITS.maxQueryParams) return { rule: 'query_params', status: 400 };
    if (CONTROL.test(k) || /[\u0000]/.test(v)) return { rule: 'query_control', status: 400 };
    if (SCRIPTY.test(v) || SCRIPTY.test(k)) return { rule: 'query_script', status: 400 };
  }
  let count = 0;
  let bytes = 0;
  for (const [k, v] of req.headers) {
    count++;
    bytes += k.length + v.length + 4;
    if (/[\u0000\r\n]/.test(v)) return { rule: 'header_control', status: 400 };
  }
  if (count > WAF_LIMITS.maxHeaders || bytes > WAF_LIMITS.maxHeaderBytes) return { rule: 'headers', status: 431 };
  return null;
}

export function wafLite(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const p = wafProblem({ method: c.req.method, url: c.req.url, headers: c.req.raw.headers });
    if (p) throw new WafRejectedError(p.rule, p.status);
    await next();
  };
}
