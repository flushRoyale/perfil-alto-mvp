-- BO-B infrastructure (§4.4.0): hash-chain heads and checkpoints, the audit log, jobs, the domain-event outbox, rate
-- limits, idempotency, the key tables, and the yearly counters behind next_yearly_ref (tracking numbers, application
-- refs). schema_migrations is created by the migration runner. RLS: 0029_policies; inventory tags: 0020.

CREATE TABLE ledger_heads (
  ledger text PRIMARY KEY CHECK (ledger IN ('audit', 'consent')),
  last_seq bigint NOT NULL DEFAULT 0,
  head_hash bytea NOT NULL DEFAULT '\x0000000000000000000000000000000000000000000000000000000000000000'::bytea,   -- genesis
  updated_at timestamptz NOT NULL DEFAULT app_now()
);
INSERT INTO ledger_heads (ledger) VALUES ('audit'), ('consent');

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

CREATE TABLE audit_events (                                                  -- append-only; insert only via audit_append()
  seq bigint PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  txid bigint NOT NULL DEFAULT txid_current(),
  category text NOT NULL CHECK (category IN ('auth', 'consent', 'data_access', 'data_inflow', 'admin', 'config', 'security',
    'document', 'kyc', 'lender', 'support', 'complaint', 'notification', 'system')),
  action text NOT NULL CHECK (action ~ '^[a-z0-9_]+(\.[a-z0-9_]+)+$'),   -- taxonomy §18.1
  outcome text NOT NULL CHECK (outcome IN ('success', 'denied', 'failure')),
  actor_type text NOT NULL CHECK (actor_type IN ('borrower', 'lender_user', 'api_client', 'staff', 'promoter', 'public', 'system')),
  actor_id uuid,
  actor_org_id uuid,
  actor_label text,                          -- e.g. 'Banco A · Ana P. · Agencia 16 de Julio' (never borrower PII)
  subject_borrower_id uuid,
  consent_id uuid,
  purpose_code text,
  data_scopes text[] NOT NULL DEFAULT '{}',
  resource_type text,
  resource_id text,
  reason_code text,
  reason_text_enc bytea,                     -- ENC(s:audit); its SHA-256 is inside the hashed payload
  request_id text,
  ip_hmac bytea,
  ua_family text,
  visible_to_borrower boolean NOT NULL DEFAULT false,
  visibility_hold_until timestamptz,
  details jsonb NOT NULL DEFAULT '{}',      -- ids/codes/counts only (AuditService validates keys)
  payload_canonical bytea NOT NULL,
  prev_hash bytea NOT NULL,
  record_hash bytea NOT NULL,
  CHECK (category <> 'data_access' OR actor_type NOT IN ('lender_user', 'api_client') OR consent_id IS NOT NULL),
  CHECK (jsonb_typeof(details) = 'object')
);
CREATE INDEX ON audit_events (subject_borrower_id, seq) WHERE visible_to_borrower;
CREATE INDEX ON audit_events (category, occurred_at);
CREATE INDEX ON audit_events (consent_id, seq) WHERE consent_id IS NOT NULL;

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

CREATE TABLE domain_events (                                                 -- transactional outbox (§20.5); insert via event_emit()
  seq bigserial PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  name text NOT NULL CHECK (name ~ '^[a-z_]+(\.[a-z_]+)+$'),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  occurred_at timestamptz NOT NULL,
  txid bigint NOT NULL DEFAULT txid_current()
);

CREATE TABLE event_consumers (
  handler text PRIMARY KEY,
  last_seq bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT app_now()
);

CREATE TABLE rate_limit_buckets (                                            -- via rate_take()
  bucket_key text PRIMARY KEY,
  tokens double precision NOT NULL,
  capacity int NOT NULL CHECK (capacity > 0),
  refill_per_sec double precision NOT NULL CHECK (refill_per_sec > 0),
  updated_at timestamptz NOT NULL
);

CREATE TABLE idempotency_keys (                                              -- via idem_lookup() / idem_store()
  api_client_id uuid NOT NULL,
  idem_key text NOT NULL CHECK (idem_key ~ '^[A-Za-z0-9-]{8,64}$'),
  method text NOT NULL,
  path text NOT NULL,
  request_hash bytea NOT NULL,
  status_code int NOT NULL,
  response_body_enc bytea,                   -- ENC(s:idem)
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,           -- +24 h
  PRIMARY KEY (api_client_id, idem_key)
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

CREATE TABLE borrower_keys (
  borrower_id uuid NOT NULL,
  version int NOT NULL CHECK (version >= 1),
  wrapped_dek bytea NULL,                    -- NULL = crypto-shredded (§5.1)
  kek_version int NOT NULL,
  created_at timestamptz NOT NULL,
  destroyed_at timestamptz,
  PRIMARY KEY (borrower_id, version),
  CHECK ((wrapped_dek IS NULL) = (destroyed_at IS NOT NULL))
);

-- Yearly human-facing sequences: 'RC' (complaint tracking numbers) and 'PA' (application refs), 6 digits (§4.1).
CREATE TABLE yearly_refs (                                                   -- via next_yearly_ref()
  kind text NOT NULL CHECK (kind IN ('RC', 'PA')),
  year int NOT NULL CHECK (year BETWEEN 2020 AND 2200),
  last_value bigint NOT NULL CHECK (last_value BETWEEN 0 AND 999999),
  PRIMARY KEY (kind, year)
);
