// src/contracts/http.ts
import type { Context, MiddlewareHandler } from 'hono';
import type { Claims, Tx } from './platform.ts';
import type { AuditAction, ScopedSection, LenderReadCtx } from './module.ts';
import type { RouteDef } from './routes.ts';
import type { ProblemCode } from './errors.ts';
import type {
  BorrowerStatus, OnboardingStep, KycStatus, StepUpAction, OrgKind, OrgRole, Permission, ScopeToken, OutboundScope, PurposeCode,
} from './vocab.ts';
import type { RequestId, BorrowerId, OrgUserId, OrgId, LenderId, ConsentId, Uuid, PlaneId } from './primitives.ts';

export type AppKind = 'web' | 'partner' | 'console' | 'api' | 'devtools';

export interface AppEnv {
  Variables: {
    requestId: RequestId; appKind: AppKind; nonce: string; now: Date; plane: PlaneId;
    csrfToken?: string; flowId?: Uuid;
    borrower?: BorrowerCtx; stepUp?: StepUpProof;
    orgUser?: OrgUserCtx;
    apiClient?: ApiClientCtx; token?: AccessTokenCtx;
  };
}

export interface BorrowerCtx {
  borrowerId: BorrowerId; sessionId: Uuid; deviceId: Uuid;
  status: BorrowerStatus; onboardingStep: OnboardingStep; kycStatus: KycStatus;
  device: { status: 'trusted' | 'cooling_off'; firstDevice: boolean; consentCapableAt: Date; staffMarked: boolean };
  consentHoldUntil: Date | null;
  authMethod: 'pin' | 'passkey' | 'otp+pin';
  phoneHint: string;                                         // '***01'
  isSynthetic: boolean;
  /** Claims for withRole('app_borrower', …): borrower_id, session_id, device_id, actor_type, request_id (+ proofs). */
  claims(extra?: { step_up_id?: Uuid; pin_proof_id?: Uuid }): Claims;
}
export interface StepUpProof { id: Uuid; action: StepUpAction; actionHashHex: string; completedAt: Date; otpChannel: 'whatsapp' | 'sms' }

export interface OrgUserCtx {
  orgUserId: OrgUserId; orgId: OrgId; orgKind: OrgKind; roles: readonly OrgRole[]; branchId: Uuid | null;
  app: 'partner' | 'console'; sessionId: Uuid; freshAssertionAt: Date; emergencyGrantId: Uuid | null;
  securityOwner: boolean;
  displayLabel: string;                                      // 'Ana P.' (actor_label; never borrower data)
  officerCode: string | null;
  can(p: Permission): boolean;
  /** app_lender / app_staff (BO-B) or ctl_org (control) claims for this user. */
  claims(extra?: { review_item_id?: Uuid; support_case_id?: Uuid; emergency_grant_id?: Uuid; consent_id?: ConsentId }): Claims;
}

export interface ApiClientCtx { apiClientId: Uuid; clientId: string; lenderId: LenderId; plane: PlaneId; x5tS256: string; keyId: string; actorRef: string | null }
export interface AccessTokenCtx {
  tokenId: Uuid; type: 'consent' | 'reporting'; consentId: ConsentId | null;
  scopes: readonly ScopeToken[]; purpose: PurposeCode; applicationRef: string | null; expiresAt: Date;
}

/** Metadata recorded for every page route (route inventory, guards, NN-6 meta-test). */
export interface PageRouteMeta {
  guard: 'public' | 'pre_auth' | 'borrower' | 'borrower_consent_capable' | 'org';
  permission?: Permission;                                   // required when guard = 'org'
  audit?: 'data_access' | 'none';                            // 'data_access' ⇒ the handler must call audit.recordDataAccess
  schema?: { params?: unknown; query?: unknown; body?: unknown };   // `v.*` schemas (src/platform/validation)
  bodyLimitBytes?: number;                                   // default 16 384
}

/** Lender API v0 route declaration (§8.1); `path` must equal a ROUTES.api.* path. */
export interface ApiRouteDef {
  method: 'GET' | 'POST';
  path: RouteDef['path'];
  auth: 'consent' | 'reporting' | 'token_endpoint' | 'public_metadata';
  purpose?: PurposeCode;                                     // required for 'consent' | 'reporting'
  scopes?: readonly ScopeToken[] | 'any-granted';
  dataAccess: boolean;                                       // true ⇒ ctx.recordAccess before provider reads (RLS enforces)
  idempotent?: boolean;                                      // POST ⇒ Idempotency-Key required
  bodyLimitBytes?: number;                                   // default 65 536
  handler: (ctx: ApiContext) => Promise<ApiResult>;
}
export interface ApiContext {
  c: Context<AppEnv>; client: ApiClientCtx; token: AccessTokenCtx;
  purpose: PurposeCode; applicationRef: string | null; interactionId: string; idempotencyKey: string | null;
  params: Readonly<Record<string, string>>; query: Readonly<Record<string, string>>; body: unknown;   // already validated
  /** One app_lender transaction per request, with lender_id, actor and consent_id claims. */
  tx<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  recordAccess(tx: Tx, action: AuditAction, scopesReturned: readonly OutboundScope[], resource?: { type: string; id: string }): Promise<Uuid>;
  /** Runs the scoped-data providers for `scopes` ∩ token scopes (E6). */
  readSections(tx: Tx, scopes: readonly OutboundScope[], query?: LenderReadCtx['query']): Promise<readonly ScopedSection[]>;
}
export type ApiResult =
  | { status: 200 | 201 | 202; body: unknown; headers?: Readonly<Record<string, string>> }
  | { status: 400 | 401 | 403 | 404 | 409 | 422 | 429; problem: ProblemCode; detail?: string };

export type GuardMiddleware = MiddlewareHandler<AppEnv>;    // requireBorrower(), requireStepUp(…), … (§6.4)
