-- Profile (§4.4.5, §2.3 tier integrity, NN-9). Values change as new rows (supersedes_id) plus a status flip; the
-- CHECKs make "Verified without a source check" impossible; trigger data_items_doc_gate (0018) guards evidence.

CREATE TABLE data_items (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  item_type text NOT NULL CHECK (item_type IN ('income.qr_month', 'income.other_month', 'savings.balance', 'business.costs_month')),
  period text CHECK (period ~ '^\d{4}-\d{2}$'),
  value_enc bytea NOT NULL,                  -- ENC(b) {centavos, count?}
  tier text NOT NULL CHECK (tier IN ('verified', 'self_reported', 'third_party')),
  evidence text CHECK (evidence IN ('document_attached')),
  source text NOT NULL CHECK (source IN ('bancoa_pull', 'statement_upload', 'self_report', 'benchmark', 'computed')),
  source_ref uuid,
  source_document_id uuid REFERENCES documents (id),
  evidence_hash bytea,
  verified_at timestamptz,
  shock_period_code text,
  flags text[] NOT NULL DEFAULT '{}'
    CHECK (flags <@ ARRAY['conflict_verified', 'round_trip_suspect', 'benchmark_low', 'borrower_flagged', 'downgraded']::text[]),
  round_trip_excluded_enc bytea,             -- ENC(b) suspect amount excluded from income
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'disputed', 'deleted')),
  supersedes_id uuid REFERENCES data_items (id),
  created_by text NOT NULL CHECK (created_by IN ('system', 'borrower')),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  -- tier integrity (NN-9, §2.3) --------------------------------------------------------------------------------------
  CHECK (tier <> 'verified' OR (source = 'bancoa_pull' AND verified_at IS NOT NULL AND evidence_hash IS NOT NULL AND source_ref IS NOT NULL)),
  CHECK (evidence IS NULL OR (source = 'statement_upload' AND source_document_id IS NOT NULL AND evidence_hash IS NOT NULL)),
  CHECK (source <> 'statement_upload' OR tier = 'self_reported'),
  CHECK (source <> 'self_report' OR (tier = 'self_reported' AND evidence IS NULL)),
  CHECK (source <> 'benchmark' OR tier = 'third_party')
);
CREATE INDEX ON data_items (borrower_id, item_type, period) WHERE status = 'active';

CREATE TABLE obligations (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  kind text NOT NULL CHECK (kind IN ('pasanaku', 'supplier_credit', 'family_loan', 'informal_lender', 'bank_loan', 'other')),
  formality text GENERATED ALWAYS AS (CASE WHEN kind = 'bank_loan' THEN 'formal' ELSE 'informal' END) STORED,
  frequency text NOT NULL CHECK (frequency IN ('daily', 'weekly', 'biweekly', 'monthly', 'irregular')),
  details_enc bytea NOT NULL,                -- ENC(b) per-kind JSON (§10.4)
  monthly_equiv_enc bytea NOT NULL,          -- ENC(b) centavos, server-computed
  tier text NOT NULL CHECK (tier IN ('verified', 'self_reported')),
  evidence text CHECK (evidence IN ('document_attached')),
  source text NOT NULL CHECK (source IN ('self_report', 'bancoa_pull')),
  source_ref uuid,
  source_document_id uuid REFERENCES documents (id),
  evidence_hash bytea,
  verified_at timestamptz,
  flags text[] NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('draft', 'active', 'closed', 'superseded', 'deleted')),
  supersedes_id uuid,
  created_by text NOT NULL CHECK (created_by IN ('system', 'borrower')),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  closed_at timestamptz,
  CHECK (tier <> 'verified' OR (source = 'bancoa_pull' AND verified_at IS NOT NULL AND evidence_hash IS NOT NULL)),
  CHECK (source <> 'self_report' OR tier = 'self_reported'),
  CHECK (evidence IS NULL OR source_document_id IS NOT NULL)
);
CREATE INDEX ON obligations (borrower_id) WHERE status = 'active';

CREATE TABLE essentials (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  household_size smallint NOT NULL CHECK (household_size BETWEEN 1 AND 20),
  students smallint NOT NULL DEFAULT 0 CHECK (students >= 0),
  housing_mode text NOT NULL CHECK (housing_mode IN ('rent', 'anticretico', 'own', 'family')),
  anticretico_ends_on date,
  amounts_enc bytea NOT NULL,                -- ENC(b) {rent, food, school, transport, utilities, health} centavos
  benchmark_check jsonb NOT NULL,            -- {version, food:'ok'|'below_p10'|'above_p90', …} - no amounts
  tier text NOT NULL DEFAULT 'self_reported' CHECK (tier = 'self_reported'),
  status text NOT NULL CHECK (status IN ('current', 'superseded')),
  created_at timestamptz NOT NULL DEFAULT app_now()
);
CREATE UNIQUE INDEX essentials_one_current ON essentials (borrower_id) WHERE status = 'current';

CREATE TABLE income_summaries (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  algo_version text NOT NULL,
  window_start text NOT NULL,
  window_end text NOT NULL,
  months_used smallint NOT NULL,
  months_excluded_shock text[] NOT NULL DEFAULT '{}',
  tier_mix text NOT NULL CHECK (tier_mix IN ('verified', 'mixed', 'self_reported_doc')),
  stats_enc bytea NOT NULL,                  -- ENC(b) {median, mean, best, worst, cv, months:[…]}
  input_item_ids uuid[] NOT NULL DEFAULT '{}',
  inputs_hash bytea NOT NULL,
  status text NOT NULL CHECK (status IN ('current', 'superseded')),
  computed_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX income_summaries_one_current ON income_summaries (borrower_id) WHERE status = 'current';

CREATE TABLE bancoa_pulls (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  authorization_consent_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('requested', 'fetching', 'succeeded', 'failed', 'not_a_client')),
  requested_at timestamptz NOT NULL,
  completed_at timestamptz,
  months_covered smallint,
  response_hash bytea,
  response_enc bytea,                        -- ENC(b); kept 30 d then nulled
  error_code text,
  attempt smallint NOT NULL DEFAULT 1
);

CREATE TABLE data_corrections (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  target_table text NOT NULL CHECK (target_table IN ('data_items', 'obligations', 'essentials', 'borrower_identity', 'borrower_business')),
  target_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('correct', 'flag_error')),
  proposed_enc bytea,                        -- ENC(b)
  note_enc bytea,                            -- ENC(b)
  status text NOT NULL CHECK (status IN ('applied', 'pending_review', 'accepted', 'rejected')),
  review_item_id uuid,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  resolved_at timestamptz
);

CREATE TABLE fraud_flags (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  code text NOT NULL CHECK (code IN ('round_trip_qr', 'self_report_conflict', 'device_velocity', 'consent_device_velocity',
    'signup_velocity', 'duplicate_identity', 'duplicate_document', 'coercion_report', 'doc_forgery_suspect', 'rushed_consent',
    'officer_pattern')),
  severity text NOT NULL CHECK (severity IN ('low', 'medium', 'high')),
  evidence jsonb NOT NULL DEFAULT '{}',     -- ids, counts, hmacs
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'confirmed', 'dismissed')),
  review_item_id uuid,
  effect text NOT NULL DEFAULT 'none' CHECK (effect IN ('none', 'consent_block', 'tier_downgrade', 'income_exclusion')),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  resolved_at timestamptz
);
CREATE INDEX ON fraud_flags (borrower_id, code);
