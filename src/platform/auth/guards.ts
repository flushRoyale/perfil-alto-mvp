// Guards (§6.4) as importable middleware for module route chains. Each delegates, per request, to the
// implementation installed by the listener's session layer (web: borrower guards; partner/console: org guards;
// api: the gateway), so modules import them statically and several test platforms can coexist in one process.
//
//   requireBorrower()                       sets c.var.borrower; 302 → /entrar?next=<path>
//   requireConsentCapableDevice()           status≠revoked ∧ consent_capable_at ≤ now ∧ !staff_marked ∧ !consent_hold
//   requireStepUp(action, params, summary)  no valid proof → /s/confirmar/:id; proof → c.var.stepUp (POST routes)
//   requireOrgUser({ app, anyRole?, permission? })
//   requireFreshAssertion(maxAgeSec = 300)  re-prompts the passkey
//   requireApiClient()                      mTLS + IP allowlist + signature; sets c.var.apiClient
import type { Context, MiddlewareHandler } from 'hono';
import { AppError } from '../../contracts/errors.ts';
import type { AppEnv } from '../../contracts/http.ts';
import type { OrgRole, Permission, StepUpAction } from '../../contracts/vocab.ts';
import { scratch } from '../http/context.ts';
import type { BorrowerGuards } from './borrower/index.ts';

export interface OrgGuards {
  requireOrgUser(o: { app: 'partner' | 'console'; anyRole?: readonly OrgRole[]; permission?: Permission }): MiddlewareHandler<AppEnv>;
  requireFreshAssertion(maxAgeSec?: number): MiddlewareHandler<AppEnv>;
}
export interface ApiGuards { requireApiClient(): MiddlewareHandler<AppEnv> }

export const BORROWER_GUARDS = 'guards';
export const ORG_GUARDS = 'orgGuards';
export const API_GUARDS = 'apiGuards';

function impl<T>(c: Context<AppEnv>, key: string, what: string): T {
  const g = scratch<T>(c, key);
  if (!g) throw new AppError('internal', 500, 'err.internal', { guard: what });
  return g;
}

export function requireBorrower(): MiddlewareHandler<AppEnv> {
  return (c, next) => impl<BorrowerGuards>(c, BORROWER_GUARDS, 'borrower').requireBorrower()(c, next);
}

export function requireConsentCapableDevice(): MiddlewareHandler<AppEnv> {
  return (c, next) => impl<BorrowerGuards>(c, BORROWER_GUARDS, 'consent_capable').requireConsentCapableDevice()(c, next);
}

export function requireStepUp(action: StepUpAction, params: (c: Context<AppEnv>) => Promise<Record<string, unknown>>,
  summaryEs: (c: Context<AppEnv>) => Promise<string>): MiddlewareHandler<AppEnv> {
  return (c, next) => impl<BorrowerGuards>(c, BORROWER_GUARDS, 'step_up').requireStepUp(action, params, summaryEs)(c, next);
}

export function requireOrgUser(o: { app: 'partner' | 'console'; anyRole?: readonly OrgRole[]; permission?: Permission }): MiddlewareHandler<AppEnv> {
  return (c, next) => impl<OrgGuards>(c, ORG_GUARDS, 'org').requireOrgUser(o)(c, next);
}

export function requireFreshAssertion(maxAgeSec = 300): MiddlewareHandler<AppEnv> {
  return (c, next) => impl<OrgGuards>(c, ORG_GUARDS, 'fresh_assertion').requireFreshAssertion(maxAgeSec)(c, next);
}

export function requireApiClient(): MiddlewareHandler<AppEnv> {
  return (c, next) => impl<ApiGuards>(c, API_GUARDS, 'api_client').requireApiClient()(c, next);
}
