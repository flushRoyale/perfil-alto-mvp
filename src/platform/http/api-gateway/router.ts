// API route registry (§8.1, E2): every /v0 route is a declaration (auth, purpose, scopes, dataAccess, idempotent).
// A consent or reporting route without purpose and scopes, a POST without idempotency, an unknown path or a duplicate
// is a boot error, so deny-by-default holds by construction.
import type { ApiRouteDef } from '../../../contracts/http.ts';
import { ROUTES, type RouteDef } from '../../../contracts/routes.ts';
import { SCOPES, type PurposeCode, type ScopeToken } from '../../../contracts/vocab.ts';

export class ApiRouteError extends Error {
  constructor(readonly problems: readonly string[]) { super(`api routes:\n  ${problems.join('\n  ')}`); this.name = 'ApiRouteError'; }
}

const API_ROUTES = Object.values(ROUTES.api) as readonly RouteDef[];
const CONSENT_PURPOSES: readonly PurposeCode[] = ['loan_evaluation', 'rebuild_referral'];

/** Problems of a set of API route declarations (empty = valid). Foundation routes (token, metadata) are not declarable. */
export function apiRouteProblems(defs: readonly ApiRouteDef[]): string[] {
  const p: string[] = [];
  const seen = new Set<string>();
  for (const r of defs) {
    const where = `${r.method} ${r.path}`;
    const rd = API_ROUTES.find((x) => x.path === r.path);
    if (!rd) p.push(`${where}: not a ROUTES.api path`);
    else if (rd.owner !== 'lender') p.push(`${where}: owned by ${rd.owner}`);
    if (!r.path.startsWith('/v0/')) p.push(`${where}: API routes live under /v0`);
    if (seen.has(where)) p.push(`${where}: declared twice`);
    seen.add(where);
    if (r.auth !== 'consent' && r.auth !== 'reporting') p.push(`${where}: auth must be consent or reporting (token_endpoint and public_metadata are foundation routes)`);
    if (r.auth === 'consent' || r.auth === 'reporting') {
      if (!r.purpose) p.push(`${where}: ${r.auth} route without purpose (E2)`);
      if (!r.scopes || (Array.isArray(r.scopes) && r.scopes.length === 0)) p.push(`${where}: ${r.auth} route without scopes (E2)`);
      if (r.auth === 'reporting' && r.purpose && r.purpose !== 'repayment_reporting') p.push(`${where}: reporting routes have purpose repayment_reporting`);
      if (r.auth === 'consent' && r.purpose && !CONSENT_PURPOSES.includes(r.purpose)) p.push(`${where}: consent routes have purpose loan_evaluation or rebuild_referral`);
      if (Array.isArray(r.scopes)) for (const s of r.scopes as readonly ScopeToken[]) if (!(s in SCOPES)) p.push(`${where}: unknown scope ${s}`);
    }
    if (r.method === 'POST' && r.idempotent !== true) p.push(`${where}: POST routes must be idempotent (Idempotency-Key)`);
    if (typeof r.dataAccess !== 'boolean') p.push(`${where}: dataAccess must be declared`);
    if (r.bodyLimitBytes !== undefined && (r.bodyLimitBytes < 1 || r.bodyLimitBytes > 1_048_576)) p.push(`${where}: bodyLimitBytes out of range`);
  }
  return p;
}

export function assertApiRoutes(defs: readonly ApiRouteDef[]): void {
  const p = apiRouteProblems(defs);
  if (p.length) throw new ApiRouteError(p);
}
