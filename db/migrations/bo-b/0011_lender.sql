-- Lender interaction (§4.4.8, §8, §9): applications, decisions, loans, repayment reports, referrals.

CREATE TABLE loan_applications (
  id uuid PRIMARY KEY,
  lender_id uuid NOT NULL REFERENCES grantees (lender_id),
  branch_id uuid,
  application_ref text NOT NULL,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  consent_id uuid NOT NULL,
  origin text NOT NULL CHECK (origin IN ('borrower_initiated', 'assisted', 'remote')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'rejected', 'needs_info', 'withdrawn')),
  assigned_user_id uuid,
  opened_at timestamptz NOT NULL,
  first_viewed_at timestamptz,
  decided_at timestamptz,
  UNIQUE (lender_id, application_ref)
);
CREATE INDEX ON loan_applications (consent_id);
CREATE INDEX ON loan_applications (borrower_id);

CREATE TABLE lender_decisions (                                              -- append-only
  id uuid PRIMARY KEY,
  application_id uuid NOT NULL REFERENCES loan_applications (id),
  decision text NOT NULL CHECK (decision IN ('approved', 'rejected', 'needs_info')),
  reason_code text NOT NULL,
  note_enc bytea,                            -- ENC(b)
  loan_ref text,
  amount_enc bytea,                          -- ENC(b)
  term_months smallint,
  installment_enc bytea,                     -- ENC(b)
  ceiling_result_id uuid,
  decided_by_type text NOT NULL CHECK (decided_by_type IN ('lender_user', 'api_client')),
  decided_by_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('portal', 'api')),
  view_to_decision_ms int,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  CHECK (decision <> 'approved' OR loan_ref IS NOT NULL)
);
CREATE INDEX ON lender_decisions (application_id, created_at);

CREATE TABLE loans (
  id uuid PRIMARY KEY,
  lender_id uuid NOT NULL,
  loan_ref text NOT NULL,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  application_id uuid NOT NULL REFERENCES loan_applications (id),
  reporting_consent_id uuid NULL,
  amount_enc bytea,                          -- ENC(b)
  term_months smallint,
  disbursed_on date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paid_off', 'written_off', 'closed')),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  UNIQUE (lender_id, loan_ref)
);

CREATE TABLE repayment_submissions (                                         -- append-only
  id uuid PRIMARY KEY,
  lender_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('api', 'csv')),
  period text CHECK (period ~ '^\d{4}-\d{2}$'),
  file_sha256 bytea,
  file_object_key text,                      -- WORM repayment-files (CSV channel)
  signature_kid text,
  signature_valid boolean NOT NULL,
  submitted_by_type text NOT NULL CHECK (submitted_by_type IN ('lender_user', 'api_client')),
  submitted_by_id uuid,
  row_count int,
  accepted_count int,
  rejected_count int,
  rejections jsonb,
  idempotency_key text,
  received_at timestamptz NOT NULL
);

CREATE TABLE repayment_reports (                                             -- append-only; the latest row per (loan, period) wins
  id uuid PRIMARY KEY,
  loan_id uuid NOT NULL REFERENCES loans (id),
  lender_id uuid NOT NULL,
  period text NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  status text NOT NULL CHECK (status IN ('on_time', 'late', 'missed', 'reprogrammed_ds5630', 'paid_off')),
  days_late smallint,
  shock_period_code text,
  submission_id uuid REFERENCES repayment_submissions (id),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  CHECK (status <> 'late' OR days_late > 0)
);
CREATE INDEX ON repayment_reports (loan_id, period, created_at);

CREATE TABLE referrals (
  id uuid PRIMARY KEY,
  lender_id uuid NOT NULL,
  application_id uuid NOT NULL REFERENCES loan_applications (id),
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  referral_consent_id uuid NOT NULL,
  reason_codes text[] NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'declined', 'completed', 'expired')),
  created_by_type text NOT NULL CHECK (created_by_type IN ('lender_user', 'api_client')),
  created_by_id uuid,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  plan_id uuid
);

CREATE TABLE pilot_baselines (
  id uuid PRIMARY KEY,
  lender_id uuid NOT NULL,
  as_of date NOT NULL,
  approval_rate_bp int CHECK (approval_rate_bp BETWEEN 0 AND 10000),
  default_rate_bp int CHECK (default_rate_bp BETWEEN 0 AND 10000),
  late30_rate_bp int CHECK (late30_rate_bp BETWEEN 0 AND 10000),
  source_note text,
  entered_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT app_now()
);

CREATE TABLE portal_exports (
  id uuid PRIMARY KEY,
  lender_id uuid NOT NULL,
  user_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('pilot_applications_csv')),
  row_count int NOT NULL,
  watermark_id text NOT NULL,
  sha256 bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT app_now()
);
