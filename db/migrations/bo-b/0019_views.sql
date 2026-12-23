-- Borrower views (§4.4.0, §4.6, §18.5). security_invoker: RLS of the caller applies to every base table, and the
-- borrower's column grants (0028) cover exactly the columns these views read. SELECT on the views: app_borrower.

-- What borrowers see at /s/mis-datos/accesos (owner selfservice; AccessLogService reads it).
CREATE VIEW borrower_access_log WITH (security_invoker = true) AS
  SELECT seq, event_id, occurred_at, actor_type, actor_label, action, data_scopes, purpose_code, consent_id, resource_type
  FROM audit_events
  WHERE visible_to_borrower AND (visibility_hold_until IS NULL OR visibility_hold_until <= app_now())
    AND subject_borrower_id = app_borrower_id();

-- KYC result columns only (no vendor scores, vendor refs or extracted data).
CREATE VIEW my_identity_status WITH (security_invoker = true) AS
  SELECT id AS identity_check_id, attempt_no, purpose, liveness_mode, status, auto_outcome, final_decision, decision_reason_code,
         created_at, decided_at
  FROM identity_checks
  WHERE borrower_id = app_borrower_id();

-- The borrower's applications with the latest decision, the loan and the referral (status columns only).
CREATE VIEW my_applications WITH (security_invoker = true) AS
  SELECT a.id AS application_id, a.lender_id, a.application_ref, a.consent_id, a.origin, a.status, a.opened_at, a.decided_at,
         d.decision AS last_decision, d.reason_code AS last_reason_code, d.created_at AS last_decision_at,
         l.id AS loan_id, l.status AS loan_status, l.disbursed_on, l.term_months,
         r.id AS referral_id, r.status AS referral_status
  FROM loan_applications a
  LEFT JOIN LATERAL (SELECT x.decision, x.reason_code, x.created_at FROM lender_decisions x
                     WHERE x.application_id = a.id ORDER BY x.created_at DESC, x.id DESC LIMIT 1) d ON true
  LEFT JOIN loans l ON l.application_id = a.id
  LEFT JOIN LATERAL (SELECT y.id, y.status FROM referrals y
                     WHERE y.application_id = a.id ORDER BY y.created_at DESC, y.id DESC LIMIT 1) r ON true
  WHERE a.borrower_id = app_borrower_id();

-- Monthly repayment reports of the borrower's loans (corrections append; the latest row per period wins).
CREATE VIEW my_repayments WITH (security_invoker = true) AS
  SELECT r.id AS report_id, r.loan_id, l.lender_id, r.period, r.status, r.days_late, r.shock_period_code, r.created_at
  FROM repayment_reports r JOIN loans l ON l.id = r.loan_id
  WHERE l.borrower_id = app_borrower_id();
