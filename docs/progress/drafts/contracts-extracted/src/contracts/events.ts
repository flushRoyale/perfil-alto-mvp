// src/contracts/events.ts
import type {
  ModuleKey, OnboardingStep, KycFinalDecision, ConsentDirection, PurposeCode, ScopeToken, ScopeType, ConsentEndReason,
  Decision, DecisionReasonCode, RepaymentStatus, ReviewQueue, FraudFlagCode, FraudEffect, ComplaintCategory, ComplaintChannel,
  VerifyResult, AcquisitionChannel,
} from './vocab.ts';
import type { Uuid, IsoDateTime, YearMonth } from './primitives.ts';

export interface DomainEventMap {
  'borrower.signed_up':               { borrower_id: Uuid; acquisition_channel: AcquisitionChannel; promoter_ticket_id: Uuid | null };
  'borrower.onboarding_step_changed': { borrower_id: Uuid; step: OnboardingStep };
  'borrower.device_bound':            { borrower_id: Uuid; device_id: Uuid; first_device: boolean };
  'borrower.phone_changed':           { borrower_id: Uuid };
  'borrower.recovered':               { borrower_id: Uuid; recovery_case_id: Uuid };
  'borrower.deletion_scheduled':      { borrower_id: Uuid; deletion_request_id: Uuid };
  'borrower.deletion_cancelled':      { borrower_id: Uuid; deletion_request_id: Uuid };
  'borrower.deleted':                 { borrower_id: Uuid };
  'identity.decided':                 { borrower_id: Uuid; identity_check_id: Uuid; decision: KycFinalDecision | 'review'; decided_by: 'auto' | 'review' };
  'document.processed':               { borrower_id: Uuid; document_id: Uuid; status: 'usable' | 'unusable'; forensics_status: string; parse_status: string };
  'document.parsed':                  { borrower_id: Uuid; document_id: Uuid; evidence_eligible: boolean };
  'document.reviewed':                { borrower_id: Uuid; document_id: Uuid; outcome: 'accept' | 'reject_unreadable' | 'reject_forgery' };
  'bancoa.pull_completed':          { borrower_id: Uuid; pull_id: Uuid; status: 'succeeded' | 'failed' | 'not_a_client' };
  'income.changed':                   { borrower_id: Uuid; source: 'bancoa_pull' | 'statement_upload' | 'self_report' | 'review'; months: readonly YearMonth[] };
  'profile.changed':                  { borrower_id: Uuid; changed_scopes: readonly ScopeType[] };
  'consent.granted':                  { consent_id: Uuid; borrower_id: Uuid; lender_id: Uuid; direction: ConsentDirection; purpose_code: PurposeCode;
                                        parent_consent_id: Uuid | null; scope_tokens: readonly ScopeToken[]; application_ref: string | null; request_id: Uuid | null };
  'consent.revoked':                  { consent_id: Uuid; borrower_id: Uuid; lender_id: Uuid; purpose_code: PurposeCode; reason_code: ConsentEndReason };
  'consent.expired':                  { consent_id: Uuid; borrower_id: Uuid; lender_id: Uuid; purpose_code: PurposeCode };
  'consent.completed':                { consent_id: Uuid; borrower_id: Uuid; lender_id: Uuid; purpose_code: PurposeCode; reason_code: ConsentEndReason };
  'consent.request_created':          { request_id: Uuid; lender_id: Uuid; mode: 'assisted' | 'remote'; targeted: boolean };
  'consent.abuse_reported':           { consent_id: Uuid; borrower_id: Uuid; lender_id: Uuid; officer_user_id: Uuid | null; complaint_id: Uuid };
  'certificate.issued':               { borrower_id: Uuid; certificate_id: Uuid; version: number };
  'certificate.revoked':              { borrower_id: Uuid; certificate_id: Uuid };
  'certificate.verified':             { borrower_id: Uuid; certificate_id: Uuid; result: VerifyResult };
  'ceiling.computed':                 { borrower_id: Uuid; ceiling_result_id: Uuid };
  'ceiling.params_activated':         { params_version: string };
  'lender.application_opened':        { application_id: Uuid; consent_id: Uuid; borrower_id: Uuid; lender_id: Uuid };
  'lender.decision_recorded':         { application_id: Uuid; decision_id: Uuid; consent_id: Uuid; borrower_id: Uuid; lender_id: Uuid;
                                        decision: Decision; reason_code: DecisionReasonCode };
  'loan.created':                     { loan_id: Uuid; borrower_id: Uuid; lender_id: Uuid; reporting_consent_id: Uuid | null };
  'repayment.reported':               { loan_id: Uuid; borrower_id: Uuid; lender_id: Uuid; period: YearMonth; status: RepaymentStatus };
  'referral.created':                 { referral_id: Uuid; borrower_id: Uuid; lender_id: Uuid; application_id: Uuid };
  'review.resolved':                  { review_item_id: Uuid; queue: ReviewQueue; subject_type: string; subject_id: Uuid; borrower_id: Uuid; outcome: string };
  'fraud.flag_raised':                { flag_id: Uuid; borrower_id: Uuid; code: FraudFlagCode; severity: 'low' | 'medium' | 'high' };
  'fraud.flag_resolved':              { flag_id: Uuid; borrower_id: Uuid; code: FraudFlagCode; status: 'confirmed' | 'dismissed'; effect: FraudEffect };
  'complaint.created':                { complaint_id: Uuid; borrower_id: Uuid | null; category: ComplaintCategory; channel: ComplaintChannel };
  'rebuild.plan_started':             { plan_id: Uuid; borrower_id: Uuid; origin: 'referral' | 'self' };
  'rebuild.checkin_completed':        { plan_id: Uuid; borrower_id: Uuid; month: YearMonth };
}
export type DomainEventName = keyof DomainEventMap;
export type DomainEventPayload<N extends DomainEventName> = DomainEventMap[N];
export interface DomainEvent<N extends DomainEventName = DomainEventName> {
  event_id: Uuid; seq: number; name: N; payload: DomainEventMap[N]; occurred_at: IsoDateTime;
}
/** Who may emit each event (boot check + static check on events.emit call sites). */
export const EVENT_PRODUCERS: { readonly [N in DomainEventName]: ModuleKey | 'foundation' } = {
  'borrower.signed_up': 'foundation', 'borrower.onboarding_step_changed': 'onboarding', 'borrower.device_bound': 'foundation',
  'borrower.phone_changed': 'foundation', 'borrower.recovered': 'foundation', 'borrower.deletion_scheduled': 'selfservice',
  'borrower.deletion_cancelled': 'selfservice', 'borrower.deleted': 'selfservice', 'identity.decided': 'onboarding',
  'document.processed': 'documents', 'document.parsed': 'documents', 'document.reviewed': 'documents',
  'bancoa.pull_completed': 'profile', 'income.changed': 'profile', 'profile.changed': 'profile',
  'consent.granted': 'consent', 'consent.revoked': 'consent', 'consent.expired': 'consent', 'consent.completed': 'consent',
  'consent.request_created': 'consent', 'consent.abuse_reported': 'consent',
  'certificate.issued': 'outputs', 'certificate.revoked': 'outputs', 'certificate.verified': 'outputs',
  'ceiling.computed': 'outputs', 'ceiling.params_activated': 'outputs',
  'lender.application_opened': 'lender', 'lender.decision_recorded': 'lender', 'loan.created': 'lender',
  'repayment.reported': 'lender', 'referral.created': 'lender',
  'review.resolved': 'foundation', 'fraud.flag_raised': 'foundation', 'fraud.flag_resolved': 'foundation',
  'complaint.created': 'selfservice', 'rebuild.plan_started': 'selfservice', 'rebuild.checkin_completed': 'selfservice',
};
