-- Control-plane tables (§4.3). No borrower personal data lives here: borrower ids appear only as opaque uuids in
-- alerts.subject, emergency_access_grants.borrower_ids and legal_requests.borrower_ids (§3.3). RLS is enabled and
-- forced on every table by 0004_grants; inventory tags come from 0008_inventory_comments.

-- organizations & people ----------------------------------------------------------------------------------------
CREATE TABLE orgs (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('platform', 'lender', 'gremio')),
  code text NOT NULL UNIQUE,
  display_name text NOT NULL,
  legal_name text,
  plane text NULL CHECK (plane IS NULL OR plane IN ('BO-B', 'BO-A', 'PY-B')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'offboarded')),
  settings jsonb NOT NULL DEFAULT '{}',      -- lender: {exports_enabled:false, officer_scope:'branch', reporting_enabled:true}
  created_at timestamptz NOT NULL DEFAULT app_now(),
  updated_at timestamptz NOT NULL DEFAULT app_now(),
  CHECK (jsonb_typeof(settings) = 'object')
);

CREATE TABLE lender_branches (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs (id),
  code text NOT NULL,
  name text NOT NULL,
  city text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  UNIQUE (org_id, code)
);

CREATE TABLE org_users (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs (id),
  email text NOT NULL,
  email_lower text NOT NULL UNIQUE,
  full_name text NOT NULL,
  roles text[] NOT NULL,                     -- SoD trigger sod_check() (§15.1)
  branch_id uuid NULL REFERENCES lender_branches (id),
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'suspended', 'offboarded')),
  security_owner boolean NOT NULL DEFAULT false,
  mfa_enrolled_at timestamptz,
  background_check_ref text,
  officer_code text NULL UNIQUE,             -- 6-char attribution code shown as QR on the officer's tablet (no PII)
  last_login_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  offboard_requested_at timestamptz,         -- HR / lender-admin request time
  offboarded_at timestamptz,
  offboarded_by uuid,
  offboard_reason text,
  CHECK (email_lower = lower(email)),
  CHECK (cardinality(roles) >= 1),
  CHECK (roles <@ ARRAY['loan_officer', 'risk_manager', 'lender_admin', 'gremio_promoter', 'verification_reviewer',
    'support_agent', 'field_agent', 'engineer', 'security_officer', 'compliance_officer', 'platform_admin']::text[]),
  CHECK (officer_code IS NULL OR officer_code ~ '^[A-Z0-9]{6}$'),
  CHECK (status <> 'active' OR mfa_enrolled_at IS NOT NULL)
);
-- exactly one named security owner (§6.6): at most one live row carries the flag
CREATE UNIQUE INDEX org_users_one_security_owner ON org_users ((true)) WHERE security_owner AND status <> 'offboarded';
CREATE INDEX ON org_users (org_id);

CREATE TABLE webauthn_credentials (
  id uuid PRIMARY KEY,
  org_user_id uuid NOT NULL REFERENCES org_users (id),
  credential_id bytea NOT NULL UNIQUE,
  public_key bytea NOT NULL,
  sign_count bigint NOT NULL DEFAULT 0,
  transports text[],
  aaguid text,
  device_type text,
  backed_up boolean,
  label text,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX ON webauthn_credentials (org_user_id);

CREATE TABLE webauthn_challenges (
  id uuid PRIMARY KEY,
  purpose text NOT NULL CHECK (purpose IN ('register', 'authenticate')),
  org_user_id uuid NULL,
  invite_id uuid NULL,
  app text NOT NULL CHECK (app IN ('partner', 'console')),
  challenge bytea NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT app_now()
);

CREATE TABLE org_invites (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs (id),
  email text NOT NULL,
  roles text[] NOT NULL,
  branch_id uuid NULL REFERENCES lender_branches (id),
  token_hash bytea NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,           -- +72 h
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  accepted_at timestamptz,
  accepted_user_id uuid,
  revoked_at timestamptz,
  CHECK (expires_at <= created_at + interval '72 hours')
);

CREATE TABLE org_sessions (
  id uuid PRIMARY KEY,
  org_user_id uuid NOT NULL REFERENCES org_users (id),
  app text NOT NULL CHECK (app IN ('partner', 'console')),
  token_hash bytea NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  last_seen_at timestamptz,
  idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  ip_hmac bytea,
  ua_family text,
  geo_country text,
  fresh_assertion_at timestamptz NOT NULL,   -- last UV passkey assertion; requireFreshAssertion() checks it
  emergency_grant_id uuid NULL,
  revoked_at timestamptz,
  revoke_reason text,
  CHECK (absolute_expires_at <= created_at + interval '8 hours')
);
CREATE INDEX ON org_sessions (org_user_id);

CREATE TABLE org_notifications (
  id uuid PRIMARY KEY,
  to_email text NOT NULL,
  template_id text NOT NULL CHECK (template_id IN ('ORG_INVITE', 'APPROVAL_REQUESTED', 'ALERT_EMAIL')),
  params jsonb NOT NULL DEFAULT '{}',
  rendered_text text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'blocked_by_guard')),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  sent_at timestamptz
);

-- lender API clients ----------------------------------------------------------------------------------------------
CREATE TABLE api_clients (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES orgs (id),
  client_id text NOT NULL UNIQUE,
  plane text NOT NULL CHECK (plane IN ('BO-B', 'BO-A', 'PY-B')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'revoked')),
  allowed_cidrs text[] NOT NULL,             -- e.g. {'127.0.0.1/32','::1/128'}
  webhook_url text,
  webhook_enabled boolean NOT NULL DEFAULT false,
  rate_limit_read_rpm int NOT NULL DEFAULT 120,
  rate_limit_write_rpm int NOT NULL DEFAULT 60,
  token_ttl_s int NOT NULL DEFAULT 300 CHECK (token_ttl_s BETWEEN 60 AND 600),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  updated_at timestamptz NOT NULL DEFAULT app_now(),
  CHECK (webhook_url IS NULL OR webhook_url ~ '^https://')
);

CREATE TABLE api_client_certs (
  id uuid PRIMARY KEY,
  api_client_id uuid NOT NULL REFERENCES api_clients (id),
  x5t_s256 text NOT NULL UNIQUE,             -- base64url SHA-256 of the DER certificate (RFC 8705)
  subject_dn text,
  issuer_dn text,
  serial_hex text,
  not_before timestamptz,
  not_after timestamptz,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'revoked')),
  requested_by uuid,
  approved_by uuid,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  revoked_at timestamptz,
  CHECK (approved_by IS NULL OR approved_by <> requested_by)
);

CREATE TABLE api_client_keys (
  id uuid PRIMARY KEY,
  api_client_id uuid NOT NULL REFERENCES api_clients (id),
  kid text NOT NULL UNIQUE,
  alg text NOT NULL CHECK (alg = 'ed25519'),
  public_key_pem text NOT NULL,
  usage text NOT NULL CHECK (usage IN ('request_signing', 'report_signing')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  revoked_at timestamptz
);

CREATE TABLE api_nonces (
  api_client_id uuid NOT NULL,
  nonce text NOT NULL,
  seen_at timestamptz NOT NULL,              -- purged after 15 min (cleanup.ephemeral)
  PRIMARY KEY (api_client_id, nonce)
);

CREATE TABLE rate_limit_buckets (
  bucket_key text PRIMARY KEY,
  tokens double precision NOT NULL,
  capacity int NOT NULL CHECK (capacity > 0),
  refill_per_sec double precision NOT NULL CHECK (refill_per_sec > 0),
  updated_at timestamptz NOT NULL
);

-- governance --------------------------------------------------------------------------------------------------------
CREATE TABLE settings_change_requests (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('lender.exports_enabled', 'lender.officer_scope', 'api_client.cert_register',
    'api_client.cidrs', 'api_client.webhook', 'api_client.key_register', 'org_user.role_grant', 'ceiling.params_activate',
    'ops.mode', 'shock_period.add', 'alert.threshold', 'benchmark.activate', 'consent.archive_export')),
  target_ref text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  requested_by uuid NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT app_now(),
  approved_by uuid,
  approved_at timestamptz,
  rejected_by uuid,
  rejected_at timestamptz,
  reject_note text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'applied', 'expired')),
  applied_at timestamptz,
  CHECK (approved_by IS NULL OR approved_by <> requested_by),
  CHECK (status NOT IN ('approved', 'applied') OR approved_by IS NOT NULL)
);

CREATE TABLE runtime_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  version int NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT app_now(),
  change_request_id uuid
);

CREATE TABLE launch_gates (
  id text PRIMARY KEY CHECK (id ~ '^(G0[1-9]|G1[01]|NN0[1-9]|NN1[012])$'),   -- 'G01'..'G11', 'NN01'..'NN12'
  title_es text NOT NULL,
  title_en text NOT NULL,
  spec_ref text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('organizational', 'technical', 'hybrid')),
  blocking boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'evidence_submitted', 'approved')),
  auto_check text NULL,
  last_auto_result jsonb,
  last_auto_at timestamptz,
  owner_user_id uuid,
  approved_by uuid,
  approved_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT app_now(),
  CHECK (status <> 'approved' OR approved_by IS NOT NULL)
);

CREATE TABLE launch_gate_evidence (                                          -- append-only
  id uuid PRIMARY KEY,
  gate_id text NOT NULL REFERENCES launch_gates (id),
  kind text NOT NULL CHECK (kind IN ('document', 'report', 'test_run', 'signed_letter', 'screenshot', 'link')),
  title text NOT NULL,
  object_key text NULL,
  sha256 bytea,
  added_by uuid,
  added_at timestamptz NOT NULL DEFAULT app_now(),
  note text
);

CREATE TABLE access_reviews (
  id uuid PRIMARY KEY,
  quarter text NOT NULL UNIQUE CHECK (quarter ~ '^[0-9]{4}-Q[1-4]$'),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed')),
  started_by uuid,
  started_at timestamptz NOT NULL DEFAULT app_now(),
  completed_by uuid,
  cosigned_by uuid,
  completed_at timestamptz,
  CHECK (cosigned_by IS NULL OR cosigned_by <> completed_by),
  CHECK (status <> 'completed' OR (completed_by IS NOT NULL AND cosigned_by IS NOT NULL AND completed_at IS NOT NULL))
);

CREATE TABLE access_review_items (
  id uuid PRIMARY KEY,
  review_id uuid NOT NULL REFERENCES access_reviews (id),
  subject_kind text NOT NULL CHECK (subject_kind IN ('org_user', 'api_client')),
  subject_id uuid NOT NULL,
  roles_snapshot text[] NOT NULL DEFAULT '{}',
  last_login_at timestamptz,
  mfa_ok boolean,
  usage_stats jsonb NOT NULL DEFAULT '{}',
  decision text CHECK (decision IN ('keep', 'revoke', 'modify')),
  decided_by uuid,
  decided_at timestamptz,
  note text,
  CHECK (decided_by IS NULL OR decided_by <> subject_id),                  -- nobody reviews their own access
  UNIQUE (review_id, subject_kind, subject_id)
);

CREATE TABLE emergency_access_grants (
  id uuid PRIMARY KEY,
  requester_id uuid NOT NULL,
  approver_id uuid,
  plane text NOT NULL CHECK (plane IN ('BO-B', 'BO-A', 'PY-B')),
  borrower_ids uuid[] NOT NULL,
  reason_code text NOT NULL CHECK (reason_code IN ('incident', 'investigation', 'legal_order')),
  reason_text text NOT NULL,
  ticket_ref text NOT NULL,
  duration_minutes smallint NOT NULL CHECK (duration_minutes BETWEEN 15 AND 120),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'denied', 'active', 'expired', 'revoked')),
  requested_at timestamptz NOT NULL DEFAULT app_now(),
  decided_at timestamptz,
  activated_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  post_review_by uuid,
  post_review_at timestamptz,
  post_review_note text,                                                     -- security officer reviews every grant (§15.4)
  CHECK (cardinality(borrower_ids) BETWEEN 1 AND 25),
  CHECK (approver_id IS NULL OR approver_id <> requester_id),
  CHECK (post_review_by IS NULL OR post_review_by NOT IN (requester_id, approver_id)),
  CHECK (char_length(reason_text) BETWEEN 20 AND 500),
  CHECK (expires_at IS NULL OR expires_at <= activated_at + interval '2 hours'),
  CHECK (status <> 'active' OR (activated_at IS NOT NULL AND expires_at IS NOT NULL AND approver_id IS NOT NULL))
);

CREATE TABLE legal_requests (
  id uuid PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT app_now(),
  authority text NOT NULL,
  order_ref text NOT NULL,
  legal_basis text,
  scope_desc text,
  borrower_ids uuid[] NOT NULL DEFAULT '{}',
  counsel_review_ref text,
  decision text NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'comply', 'partial', 'reject')),
  decided_by uuid,
  decided_at timestamptz,
  executed_at timestamptz,
  export_object_key text,
  borrower_notification text NOT NULL DEFAULT 'pending'
    CHECK (borrower_notification IN ('pending', 'sent', 'deferred_by_order', 'not_applicable')),
  notes text,
  CHECK (decision NOT IN ('comply', 'partial') OR counsel_review_ref IS NOT NULL)
);

CREATE TABLE incidents (
  id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE CHECK (code ~ '^INC-[0-9]{4}-[0-9]{3,}$'),
  title text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('SEV1', 'SEV2', 'SEV3', 'SEV4')),
  status text NOT NULL DEFAULT 'detected' CHECK (status IN ('detected', 'contained', 'eradicated', 'recovered', 'closed')),
  is_drill boolean NOT NULL DEFAULT false,
  detected_at timestamptz NOT NULL,
  declared_by uuid,
  personal_data_affected boolean,
  affected_selector jsonb,
  affected_count int,
  regulator_due_at timestamptz NOT NULL,     -- detected_at + 72 h (NN-12)
  users_due_at timestamptz NOT NULL,
  regulator_notified_at timestamptz,
  users_notified_at timestamptz,
  summary text,
  closed_at timestamptz,
  CHECK (regulator_due_at <= detected_at + interval '72 hours' AND users_due_at <= detected_at + interval '72 hours')
);

CREATE TABLE incident_events (                                               -- append-only
  id uuid PRIMARY KEY,
  incident_id uuid NOT NULL REFERENCES incidents (id),
  at timestamptz NOT NULL DEFAULT app_now(),
  actor uuid,
  kind text NOT NULL,
  note text
);

CREATE TABLE security_findings (
  id uuid PRIMARY KEY,
  source text NOT NULL CHECK (source IN ('pentest', 'dast', 'sast', 'dependency', 'secrets', 'bug_bounty', 'internal')),
  severity text NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
  title text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fixed', 'risk_accepted', 'false_positive')),
  found_at timestamptz NOT NULL DEFAULT app_now(),
  due_at timestamptz,
  fixed_at timestamptz,
  retest_passed_at timestamptz,
  ref text
);

CREATE TABLE vendors (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('kyc', 'cloud', 'whatsapp', 'sms', 'signature', 'other')),
  certifications text[] NOT NULL DEFAULT '{}',
  data_location text,
  subprocessors text,
  data_shared text,
  dpa_signed_at timestamptz,
  breach_clause boolean,
  last_review_at timestamptz,
  next_review_due date,
  evidence_ids uuid[] NOT NULL DEFAULT '{}'
);

CREATE TABLE ops_metric_entries (
  id uuid PRIMARY KEY,
  metric text NOT NULL,
  period text NOT NULL,
  value jsonb NOT NULL,
  entered_by uuid,                           -- NULL = console.metrics_rollup (aggregates only, cells < 5 suppressed)
  entered_at timestamptz NOT NULL DEFAULT app_now(),
  evidence_id uuid
);

CREATE TABLE alerts (
  id uuid PRIMARY KEY,
  rule_code text NOT NULL CHECK (rule_code ~ '^A[0-9]{2}(-b)?$'),
  severity text NOT NULL CHECK (severity IN ('info', 'low', 'medium', 'high', 'critical')),
  plane text,
  dedupe_key text NOT NULL,
  subject jsonb NOT NULL DEFAULT '{}',      -- ids only
  first_seen_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  count int NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'closed')),
  acknowledged_by uuid,
  acknowledged_at timestamptz,
  closed_by uuid,
  closed_at timestamptz,
  note text
);
CREATE UNIQUE INDEX alerts_open_dedupe ON alerts (rule_code, dedupe_key) WHERE status <> 'closed';   -- many closed rows per key allowed

CREATE TABLE alert_rule_state (
  rule_code text PRIMARY KEY,
  cursor jsonb,
  updated_at timestamptz NOT NULL DEFAULT app_now()
);

-- infra (same definitions as BO-B §4.4.0; schema_migrations is created by the migration runner) --------------------
CREATE TABLE ledger_heads (
  ledger text PRIMARY KEY CHECK (ledger IN ('audit', 'consent')),
  last_seq bigint NOT NULL DEFAULT 0,
  head_hash bytea NOT NULL DEFAULT '\x0000000000000000000000000000000000000000000000000000000000000000'::bytea,
  updated_at timestamptz NOT NULL DEFAULT app_now()
);
INSERT INTO ledger_heads (ledger) VALUES ('audit');

CREATE TABLE ledger_checkpoints (                                            -- append-only
  ledger text NOT NULL CHECK (ledger IN ('audit', 'consent')),
  period_date date NOT NULL,
  last_seq bigint NOT NULL,
  head_hash bytea NOT NULL,
  record_count bigint NOT NULL,
  prev_checkpoint_hash bytea NOT NULL,
  payload_canonical bytea NOT NULL,
  signature bytea NOT NULL,
  key_id text NOT NULL,
  object_key text NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (ledger, period_date)
);

-- Control variant of audit_events: no subject_borrower_id and no reason_text_enc (no borrower data and no *_enc
-- column in the control plane, §3.3); everything else as BO-B.
CREATE TABLE audit_events (                                                  -- append-only
  seq bigint PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  txid bigint NOT NULL DEFAULT txid_current(),
  category text NOT NULL CHECK (category IN ('auth', 'consent', 'data_access', 'data_inflow', 'admin', 'config', 'security',
    'document', 'kyc', 'lender', 'support', 'complaint', 'notification', 'system')),
  action text NOT NULL CHECK (action ~ '^[a-z0-9_]+(\.[a-z0-9_]+)+$'),
  outcome text NOT NULL CHECK (outcome IN ('success', 'denied', 'failure')),
  actor_type text NOT NULL CHECK (actor_type IN ('borrower', 'lender_user', 'api_client', 'staff', 'promoter', 'public', 'system')),
  actor_id uuid,
  actor_org_id uuid,
  actor_label text,
  consent_id uuid,
  purpose_code text,
  data_scopes text[] NOT NULL DEFAULT '{}',
  resource_type text,
  resource_id text,
  reason_code text,
  request_id text,
  ip_hmac bytea,
  ua_family text,
  visible_to_borrower boolean NOT NULL DEFAULT false,
  visibility_hold_until timestamptz,
  details jsonb NOT NULL DEFAULT '{}',
  payload_canonical bytea NOT NULL,
  prev_hash bytea NOT NULL,
  record_hash bytea NOT NULL,
  CHECK (category <> 'data_access' OR actor_type NOT IN ('lender_user', 'api_client') OR consent_id IS NOT NULL),
  CHECK (jsonb_typeof(details) = 'object')
);
CREATE INDEX ON audit_events (category, occurred_at);
CREATE INDEX ON audit_events (actor_id, seq);

CREATE TABLE job_runs (
  job text NOT NULL,
  run_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed')),
  attempt int NOT NULL DEFAULT 1,
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  error_code text,
  stats jsonb,
  PRIMARY KEY (job, run_key)
);

CREATE TABLE system_keys (
  id uuid PRIMARY KEY,
  purpose text NOT NULL CHECK (purpose IN ('otp', 'notify', 'audit', 'idem', 'archive', 'exports', 'retention', 'support', 'staging')),
  version int NOT NULL CHECK (version >= 1),
  wrapped_dek bytea,
  kek_version int NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'retired')),
  created_at timestamptz NOT NULL,
  retired_at timestamptz,
  UNIQUE (purpose, version)
);
CREATE UNIQUE INDEX system_keys_one_active ON system_keys (purpose) WHERE status = 'active';
