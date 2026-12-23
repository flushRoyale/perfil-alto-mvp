-- Self-service (§4.4.10, §10.13): the rebuild track, complaints (F10), data exports, deletion requests and the
-- identities retained for the ASFI written-authorization archive.

CREATE TABLE rebuild_plans (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  referral_id uuid NULL REFERENCES referrals (id),
  origin text NOT NULL CHECK (origin IN ('referral', 'self')),
  duration_months smallint NOT NULL CHECK (duration_months IN (3, 6)),
  focus_reasons text[] NOT NULL DEFAULT '{}',
  baseline_ceiling_id uuid,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'abandoned')),
  started_at timestamptz NOT NULL,
  target_review_on date,
  completed_at timestamptz,
  CHECK (origin <> 'referral' OR referral_id IS NOT NULL)
);

CREATE TABLE rebuild_tasks (
  id uuid PRIMARY KEY,
  plan_id uuid NOT NULL REFERENCES rebuild_plans (id),
  code text NOT NULL CHECK (code IN ('keep_qr_collection', 'monthly_checkin', 'update_obligations', 'reduce_informal_debt',
    'connect_bancoa', 'upload_statements', 'build_savings', 'check_essentials')),
  due_month text CHECK (due_month ~ '^\d{4}-\d{2}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'missed', 'not_applicable')),
  completed_at timestamptz
);

CREATE TABLE rebuild_checkins (
  id uuid PRIMARY KEY,
  plan_id uuid NOT NULL REFERENCES rebuild_plans (id),
  month text NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  notification_id uuid,
  answers jsonb NOT NULL DEFAULT '{}',      -- booleans only
  completed_at timestamptz,
  UNIQUE (plan_id, month)
);

CREATE TABLE complaints (
  id uuid PRIMARY KEY,
  tracking_no text NOT NULL UNIQUE CHECK (tracking_no ~ '^RC-[0-9]{4}-[0-9]{6}$'),
  check_code_hmac bytea,                     -- codeHmac('complaint:' + tracking_no, 4 Crockford chars)
  borrower_id uuid NULL,
  channel text NOT NULL CHECK (channel IN ('web_public', 'web_app', 'whatsapp', 'in_person', 'phone')),
  category text NOT NULL CHECK (category IN ('consent_abuse', 'data_error', 'access_problem', 'fraud_scam', 'lender_conduct',
    'privacy', 'service', 'other')),
  description_enc bytea,                     -- ENC(s:support); shredded on account deletion
  contact_phone_enc bytea,                   -- ENC(s:support)
  linked_consent_id uuid,
  status text NOT NULL CHECK (status IN ('pending_confirmation', 'received', 'in_progress', 'responded', 'closed', 'escalated')),
  priority smallint NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
  received_at timestamptz NOT NULL,
  ack_due_at timestamptz,
  response_due_at timestamptz,
  extended_until timestamptz,
  extension_reason text,
  acknowledged_at timestamptz,
  responded_at timestamptz,
  closed_at timestamptz,
  assigned_to uuid,
  resolution_enc bytea,                      -- ENC(s:support)
  CHECK (extended_until IS NULL OR extension_reason IS NOT NULL)
);
CREATE INDEX ON complaints (borrower_id) WHERE borrower_id IS NOT NULL;
CREATE INDEX ON complaints (status, response_due_at);

CREATE TABLE complaint_events (                                              -- append-only
  id uuid PRIMARY KEY,
  complaint_id uuid NOT NULL REFERENCES complaints (id),
  at timestamptz NOT NULL,
  kind text NOT NULL CHECK (kind IN ('created', 'confirmed', 'acknowledged', 'note', 'responded', 'extended', 'closed', 'escalated')),
  visible_to_borrower boolean NOT NULL DEFAULT false,
  text_enc bytea,                            -- ENC(s:support)
  actor_type text NOT NULL CHECK (actor_type IN ('borrower', 'staff', 'public', 'system')),
  actor_id uuid
);
CREATE INDEX ON complaint_events (complaint_id, at);

CREATE TABLE whatsapp_inbound (
  id uuid PRIMARY KEY,
  from_phone_bidx bytea NOT NULL,
  from_phone_enc bytea,                      -- ENC(s:support)
  text_enc bytea,                            -- ENC(s:support); never echoed back
  received_at timestamptz NOT NULL,
  provider_ref text,
  ticket_status text NOT NULL DEFAULT 'pending_login' CHECK (ticket_status IN ('pending_login', 'confirmed', 'expired')),
  complaint_id uuid,
  expires_at timestamptz NOT NULL            -- +72 h
);
CREATE INDEX ON whatsapp_inbound (from_phone_bidx);

CREATE TABLE data_exports (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  step_up_id uuid NOT NULL,
  token_hashes bytea[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT app_now(),
  expires_at timestamptz NOT NULL,           -- +10 min
  downloaded jsonb NOT NULL DEFAULT '{}'
);

CREATE TABLE deletion_requests (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  step_up_id uuid NOT NULL,
  requested_at timestamptz NOT NULL,
  scheduled_for timestamptz NOT NULL,        -- +72 h
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled', 'executing', 'done')),
  steps_done text[] NOT NULL DEFAULT '{}',
  executed_at timestamptz,
  retained_summary jsonb
);
CREATE UNIQUE INDEX deletion_requests_one_live ON deletion_requests (borrower_id) WHERE status IN ('scheduled', 'executing');

CREATE TABLE retained_identities (                                           -- 10 y, for the ASFI archive (§7.14)
  borrower_id uuid PRIMARY KEY,
  name_enc bytea NOT NULL,                   -- ENC(s:retention)
  ci_enc bytea NOT NULL,                     -- ENC(s:retention)
  kyc_summary jsonb NOT NULL,                -- {vendor, vendor_ref, verified_at}
  retained_reason text NOT NULL DEFAULT 'asfi_written_authorization_archive',
  retain_until date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT app_now()
);
