-- Consent (§4.4.6, §7). consent_ledger is the append-only, hash-chained record (insert only through the
-- consent_append_* functions, 0015); consent_state is its projection, written only by trigger consent_project().

CREATE TABLE consent_drafts (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  lender_id uuid NOT NULL REFERENCES grantees (lender_id),
  branch_id uuid,
  request_id uuid NULL,
  purpose_code text NOT NULL CHECK (purpose_code IN ('loan_evaluation', 'bancoa_data_pull')),
  application_ref text NOT NULL,
  items jsonb NOT NULL,                      -- [{scope:'income:verified', required:true, selected:true, available:true}]
  extras jsonb NOT NULL,                     -- {repayment_reporting:false, rebuild_referral:false}
  duration_days smallint NOT NULL DEFAULT 30 CHECK (duration_days BETWEEN 1 AND 180),
  one_application boolean NOT NULL DEFAULT true,
  text_versions jsonb NOT NULL,              -- {consent_loan_evaluation:{version, sha256}, …}
  draft_hash bytea NOT NULL,
  rendered_at timestamptz,
  audio_played boolean NOT NULL DEFAULT false,   -- any language; which one is never stored per person (NN-7)
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'step_up', 'granted', 'declined', 'expired')),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  expires_at timestamptz NOT NULL,           -- +30 min
  CHECK (purpose_code <> 'loan_evaluation' OR duration_days <= 90)
);

CREATE TABLE consent_requests (
  id uuid PRIMARY KEY,
  lender_id uuid NOT NULL REFERENCES grantees (lender_id),
  branch_id uuid,
  requested_by_user_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('assisted', 'remote')),
  application_ref text NOT NULL,
  purpose_code text NOT NULL DEFAULT 'loan_evaluation' CHECK (purpose_code = 'loan_evaluation'),
  requested_items jsonb NOT NULL,
  target_borrower_id uuid NULL,              -- never sent to the portal
  request_code_hmac bytea NOT NULL,          -- codeHmac('req', 6 digits)
  qr_nonce_hmac bytea NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'granted', 'declined', 'expired', 'cancelled')),
  claimed_by_borrower_id uuid,
  claimed_device_id uuid,
  claimed_at timestamptz,
  claimer_hint text,                         -- 'J. M. · ***01'
  draft_id uuid,
  consent_id uuid,
  code_attempts smallint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  expires_at timestamptz NOT NULL,           -- +15 min
  resolved_at timestamptz,
  CHECK (status NOT IN ('claimed', 'granted') OR claimed_by_borrower_id IS NOT NULL),
  CHECK (expires_at <= created_at + interval '15 minutes')
);
CREATE INDEX ON consent_requests (request_code_hmac) WHERE status = 'pending';

CREATE TABLE consent_ledger (                                                -- append-only, hash-chained
  seq bigint PRIMARY KEY,
  record_id uuid NOT NULL UNIQUE,
  consent_id uuid NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('granted', 'revoked', 'expired', 'completed')),
  direction text NOT NULL CHECK (direction IN ('outbound', 'inbound')),
  borrower_id uuid NOT NULL,
  lender_id uuid NOT NULL,
  parent_consent_id uuid NULL,
  purpose_code text NOT NULL CHECK (purpose_code IN ('loan_evaluation', 'repayment_reporting', 'rebuild_referral', 'bancoa_data_pull')),
  purpose_text_es text NOT NULL,
  application_ref text,
  scope_tokens text[] NOT NULL,
  duration_days smallint,
  one_application boolean,
  expires_at timestamptz,
  text_version text NOT NULL,
  text_sha256 bytea NOT NULL,
  confirmation jsonb NOT NULL,               -- §7.2
  actor_type text NOT NULL CHECK (actor_type IN ('borrower', 'lender_user', 'api_client', 'system')),
  reason_code text,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  payload_canonical bytea NOT NULL,
  prev_hash bytea NOT NULL,
  record_hash bytea NOT NULL,
  CHECK ((purpose_code = 'loan_evaluation') = (direction = 'outbound')),
  CHECK ((purpose_code IN ('repayment_reporting', 'rebuild_referral')) = (parent_consent_id IS NOT NULL)),
  CHECK (event_type <> 'granted' OR expires_at IS NOT NULL),
  CHECK (reason_code IS NULL OR reason_code IN ('borrower_request', 'abuse_report', 'account_deletion', 'device_compromise',
    'expiry', 'final_decision', 'loan_closed', 'no_loan', 'referral_created'))
);
CREATE INDEX ON consent_ledger (consent_id);
CREATE INDEX ON consent_ledger (borrower_id, seq);

CREATE TABLE consent_state (                                                 -- projection maintained ONLY by consent_project()
  consent_id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL,
  lender_id uuid NOT NULL,
  direction text NOT NULL,
  parent_consent_id uuid,
  purpose_code text NOT NULL,
  application_ref text,
  scope_tokens text[] NOT NULL,
  text_version text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'revoked', 'expired', 'completed')),
  granted_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  end_reason text,
  granted_seq bigint NOT NULL,
  last_seq bigint NOT NULL
);
CREATE INDEX ON consent_state (lender_id, status);
CREATE INDEX ON consent_state (borrower_id, status);
CREATE INDEX ON consent_state (parent_consent_id) WHERE parent_consent_id IS NOT NULL;

CREATE TABLE consent_receipts (                                              -- append-only
  id uuid PRIMARY KEY,
  receipt_code text NOT NULL UNIQUE,
  consent_id uuid NOT NULL,
  ledger_seq bigint NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('granted', 'revoked', 'expired', 'completed')),
  borrower_id uuid NOT NULL,
  payload_canonical bytea NOT NULL,
  signature bytea NOT NULL,                  -- Ed25519 (ledger key)
  key_id text NOT NULL,
  notification_id uuid,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  UNIQUE (ledger_seq)
);

CREATE TABLE share_codes (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  purpose text NOT NULL CHECK (purpose IN ('lender_lookup', 'certificate_verify')),
  certificate_id uuid NULL,
  code_hmac bytea NOT NULL,                  -- codeHmac('share:' + purpose, code)
  code_last2 text,
  code_enc bytea,                            -- ENC(b): lets the borrower see the code again
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired')),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  uses int NOT NULL DEFAULT 0,
  bad_attempts int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  UNIQUE (purpose, code_hmac),
  CHECK (purpose <> 'certificate_verify' OR certificate_id IS NOT NULL)
);
CREATE INDEX ON share_codes (certificate_id) WHERE certificate_id IS NOT NULL;

CREATE TABLE lender_applicant_ids (
  lender_id uuid NOT NULL,
  borrower_id uuid NOT NULL,
  applicant_id text NOT NULL UNIQUE CHECK (applicant_id ~ '^apl_[0-9A-HJKMNP-TV-Z]{26}$'),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  PRIMARY KEY (lender_id, borrower_id)
);

CREATE TABLE lender_access_tokens (                                          -- via token_issue() / token_lookup()
  id uuid PRIMARY KEY,
  token_hash bytea NOT NULL UNIQUE,          -- SHA-256 of the opaque cat_/rat_ token
  token_type text NOT NULL CHECK (token_type IN ('consent', 'reporting')),
  api_client_id uuid NOT NULL,
  lender_id uuid NOT NULL,
  consent_id uuid,
  scope_tokens text[] NOT NULL,
  purpose_code text NOT NULL,
  application_ref text,
  cnf_x5t_s256 text NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (token_type <> 'consent' OR consent_id IS NOT NULL),
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '600 seconds')   -- TTL ceiling in the DB (§8.2)
);
CREATE INDEX ON lender_access_tokens (consent_id) WHERE revoked_at IS NULL;

CREATE TABLE comprehension_checks (                                          -- anonymous: no borrower id, day only
  id uuid PRIMARY KEY,
  text_version text NOT NULL,
  q_with_whom boolean,
  q_how_long boolean,
  q_how_cancel boolean,
  audio_used boolean,
  audio_ay_used boolean,
  mode text NOT NULL CHECK (mode IN ('self', 'assisted')),
  created_on date NOT NULL
);

CREATE TABLE webhook_outbox (                                                -- via webhook_enqueue()
  id uuid PRIMARY KEY,
  lender_id uuid NOT NULL,
  event_id uuid NOT NULL UNIQUE,
  event_type text NOT NULL CHECK (event_type IN ('consent.granted', 'consent.revoked', 'consent.expired', 'profile.updated')),
  consent_id uuid NOT NULL,
  consent_seq int NOT NULL,                  -- per-consent order (§8.4)
  payload jsonb NOT NULL,                    -- ids/codes only
  dedupe_key text UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed', 'dead')),
  attempts smallint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  last_status_code int,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  delivered_at timestamptz,
  UNIQUE (consent_id, consent_seq)
);
CREATE INDEX ON webhook_outbox (status, next_attempt_at);
