// src/contracts/errors.ts
/** Lender API problem codes (RFC 9457 `code`, §8.10) plus the OAuth token errors (§8.2). */
export type ProblemCode = 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'invalid_scope' | 'invalid_token' | 'token_expired'
  | 'cert_mismatch' | 'consent_required' | 'consent_revoked' | 'consent_expired' | 'consent_completed' | 'scope_not_granted'
  | 'purpose_mismatch' | 'application_mismatch' | 'ip_not_allowed' | 'signature_invalid' | 'signature_expired' | 'replay_detected'
  | 'rate_limited' | 'idempotency_key_required' | 'idempotency_key_reuse' | 'reporting_not_authorized' | 'loan_not_found'
  | 'period_already_reported' | 'no_active_certificate' | 'not_found' | 'internal_error';
export const PROBLEM_STATUS: { readonly [C in ProblemCode]: number } = {
  invalid_request: 400, invalid_client: 401, invalid_grant: 400, invalid_scope: 400, invalid_token: 401, token_expired: 401,
  cert_mismatch: 401, consent_required: 403, consent_revoked: 403, consent_expired: 403, consent_completed: 403,
  scope_not_granted: 403, purpose_mismatch: 403, application_mismatch: 403, ip_not_allowed: 403, signature_invalid: 401,
  signature_expired: 401, replay_detected: 401, rate_limited: 429, idempotency_key_required: 400, idempotency_key_reuse: 422,
  reporting_not_authorized: 403, loan_not_found: 404, period_already_reported: 409, no_active_certificate: 404, not_found: 404,
  internal_error: 500,
};
/** Domain error codes for pages; each maps to a Spanish message key (src/platform/i18n/es.ts or the module's copy.es.ts). */
export type ErrorCode =
  | 'validation.failed' | 'csrf.invalid' | 'auth.required' | 'auth.pin_invalid' | 'auth.pin_weak' | 'auth.locked'
  | 'auth.requires_recovery' | 'auth.otp_invalid' | 'auth.otp_expired' | 'auth.otp_rate_limited' | 'auth.passkey_invalid'
  | 'auth.fresh_assertion_required' | 'stepup.required' | 'stepup.invalid'
  | 'consent.device_not_allowed' | 'consent.device_cooling_off' | 'consent.staff_device' | 'consent.device_velocity'
  | 'consent.account_on_hold' | 'consent.step_up_invalid' | 'consent.draft_changed' | 'consent.request_expired'
  | 'consent.request_code_invalid'
  | 'upload.too_large' | 'upload.bad_type' | 'upload.offset_mismatch' | 'upload.expired' | 'upload.limit_reached'
  | 'document.duplicate_own' | 'certificate.not_eligible' | 'certificate.rate_limited'
  | 'permission.denied' | 'not_found' | 'conflict' | 'rate_limited' | 'payload_too_large' | 'internal';
export type UserMessageKey = `err.${string}`;

export class AppError extends Error {
  constructor(readonly code: ErrorCode | ProblemCode, readonly httpStatus: number, readonly userMessageKey: UserMessageKey,
              readonly detail?: Readonly<Record<string, string | number | boolean>>) {
    super(code); this.name = 'AppError';
  }
}
export class ProblemError extends AppError {                      // thrown by API handlers and the gateway
  constructor(readonly problem: ProblemCode, readonly problemDetail?: string) { super(problem, PROBLEM_STATUS[problem], 'err.api'); this.name = 'ProblemError'; }
}
export class NestedTransactionError extends AppError { constructor(plane: string) { super('internal', 500, 'err.internal', { plane }); this.name = 'NestedTransactionError'; } }
export class PlaneDisabledError extends AppError { constructor(plane: string) { super('internal', 500, 'err.internal', { plane }); this.name = 'PlaneDisabledError'; } }
/** A role that cannot read the DEK (E5) sees "not found", never a crypto error. */
export class KeyUnavailableError extends AppError { constructor() { super('not_found', 404, 'err.not_found'); this.name = 'KeyUnavailableError'; } }
export class NonCanonicalNumberError extends AppError { constructor(path: string) { super('internal', 500, 'err.internal', { path }); this.name = 'NonCanonicalNumberError'; } }
/** Object hash mismatch on read (§3.4, §11.5): raises A13 through the error handler. */
export class IntegrityError extends AppError { constructor(bucket: string) { super('internal', 500, 'err.internal', { bucket }); this.name = 'IntegrityError'; } }
export class ObjectExistsError extends AppError { constructor() { super('conflict', 409, 'err.conflict'); this.name = 'ObjectExistsError'; } }
export class ObjectLockedError extends AppError { constructor() { super('conflict', 409, 'err.conflict'); this.name = 'ObjectLockedError'; } }
