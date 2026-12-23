-- Reference data (§4.4.1). Reference copies of control-plane lenders/branches (synced by tools/seed.ts and the
-- console reference sync), gremios and signup days, and the four versioned tables (immutable rows; a new version is
-- a new row; approval is a new row with approved_ref set).

CREATE TABLE grantees (
  lender_id uuid PRIMARY KEY,                -- = control orgs.id
  code text NOT NULL UNIQUE,
  display_name text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'offboarded')),
  default_request jsonb NOT NULL,            -- {required:[scope…], optional:[scope…]} (§7.6)
  webhook_enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  updated_at timestamptz NOT NULL DEFAULT app_now(),
  CHECK (jsonb_typeof(default_request -> 'required') = 'array' AND jsonb_typeof(default_request -> 'optional') = 'array')
);

CREATE TABLE grantee_branches (
  id uuid PRIMARY KEY,                       -- = control lender_branches.id
  lender_id uuid NOT NULL REFERENCES grantees (lender_id),
  code text NOT NULL,
  name text NOT NULL,
  city text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  UNIQUE (lender_id, code)
);

CREATE TABLE gremios (                                                       -- synthetic names in dev
  id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  market_name text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive'))
);

CREATE TABLE signup_days (
  id uuid PRIMARY KEY,
  gremio_id uuid NOT NULL REFERENCES gremios (id),
  day date NOT NULL,
  venue_label text,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'closed')),
  staff_user_ids uuid[] NOT NULL DEFAULT '{}',
  velocity_multiplier smallint NOT NULL DEFAULT 4 CHECK (velocity_multiplier BETWEEN 1 AND 10),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT app_now()
);

CREATE TABLE shock_periods (                                                 -- append-only
  id uuid PRIMARY KEY,
  code text NOT NULL UNIQUE,
  name_es text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('blockade', 'inflation', 'other')),
  region text,
  start_date date NOT NULL,
  end_date date NOT NULL,
  params jsonb NOT NULL DEFAULT '{}',       -- blockade-2026-05: {durationDays:55, incomeLossDepthPpm:550000}
  source_label text,
  approved_ref text,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  CHECK (end_date >= start_date)
);

CREATE TABLE benchmarks (                                                    -- append-only
  id uuid PRIMARY KEY,
  version text NOT NULL,
  category text NOT NULL CHECK (category IN ('food', 'transport', 'utilities', 'school_per_student', 'rent', 'health')),
  hh_min smallint NOT NULL CHECK (hh_min >= 1),
  hh_max smallint NOT NULL,
  p10_centavos int NOT NULL CHECK (p10_centavos >= 0),
  p50_centavos int NOT NULL,
  p90_centavos int NOT NULL,
  source_label text,
  effective_from date NOT NULL,
  UNIQUE (version, category, hh_min),
  CHECK (hh_max >= hh_min AND p10_centavos <= p50_centavos AND p50_centavos <= p90_centavos)
);

CREATE TABLE ceiling_param_sets (                                            -- append-only
  version text PRIMARY KEY,
  model_version text NOT NULL,
  params jsonb NOT NULL,
  rationale_md text,
  approved_ref text NULL,
  effective_from timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT app_now()
);

CREATE TABLE legal_text_versions (                                           -- append-only
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('terms', 'privacy', 'data_rights', 'consent_loan_evaluation', 'consent_repayment_reporting',
    'consent_rebuild_referral', 'auth_bancoa_pull')),
  version text NOT NULL CHECK (version ~ '^[0-9]+\.[0-9]+\.[0-9]+$'),
  locale text NOT NULL DEFAULT 'es-BO',
  title text NOT NULL,
  summary_json jsonb NOT NULL DEFAULT '{}',
  body_md text NOT NULL,
  body_sha256 bytea NOT NULL,
  audio_es_ref text,
  audio_ay_ref text,
  effective_from timestamptz NOT NULL,
  change_summary text,
  approved_ref text NULL,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  UNIQUE (kind, version),
  CHECK (body_sha256 = sha256(convert_to(body_md, 'UTF8')))
);
