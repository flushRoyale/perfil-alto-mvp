-- Borrower account & authentication (§4.4.2, §6.1). ENC(b) = borrower DEK, ENC(s:<purpose>) = system DEK (§5.3);
-- *_bidx / *_hmac are keyed hashes (§5.4). The device CHECK is the 24 h cooling-off floor in the DB (NN-4).

CREATE TABLE borrowers (
  id uuid PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('onboarding', 'active', 'under_review', 'restricted', 'locked', 'deletion_pending', 'deleted')),
  is_synthetic boolean NOT NULL DEFAULT false,
  phone_enc bytea NOT NULL,                  -- ENC(b) E.164 (empty after deletion: the DEK is gone)
  phone_bidx bytea NOT NULL,                 -- BIDX(phone)
  phone_bidx_version smallint NOT NULL DEFAULT 1,
  onboarding_step text NOT NULL DEFAULT 'pin' CHECK (onboarding_step IN ('pin', 'ci_front', 'ci_back', 'selfie', 'liveness',
    'kyc_wait', 'kyc_result', 'basic_info', 'done')),
  kyc_status text NOT NULL DEFAULT 'not_started' CHECK (kyc_status IN ('not_started', 'pending', 'verified', 'review', 'retry', 'rejected')),
  kyc_verified_at timestamptz,
  consent_hold_until timestamptz,            -- 24 h after phone change / recovery
  data_quality_flag text NOT NULL DEFAULT 'none' CHECK (data_quality_flag IN ('none', 'false_information_confirmed')),
  data_quality_flag_until timestamptz,
  acquisition_channel text CHECK (acquisition_channel IN ('officer', 'gremio_day', 'whatsapp_link', 'poster_qr', 'direct')),
  acquisition_ref text,                      -- officer_code or promoter ticket id; never PII
  marketing_opt_in boolean NOT NULL DEFAULT false,   -- separate opt-in (§1.4 L); no sender reads it in the MVP
  created_at timestamptz NOT NULL DEFAULT app_now(),
  updated_at timestamptz NOT NULL DEFAULT app_now(),
  deleted_at timestamptz,
  CHECK ((status = 'deleted') = (deleted_at IS NOT NULL))
);
CREATE UNIQUE INDEX borrowers_phone_live ON borrowers (phone_bidx) WHERE status <> 'deleted';

ALTER TABLE borrower_keys ADD FOREIGN KEY (borrower_id) REFERENCES borrowers (id);

CREATE TABLE borrower_identity (                                             -- lender scope identity:verified
  borrower_id uuid PRIMARY KEY REFERENCES borrowers (id),
  full_name_enc bytea NOT NULL,              -- ENC(b)
  ci_enc bytea NOT NULL,                     -- ENC(b) {number, complement, expedition}
  ci_bidx bytea NOT NULL,                    -- BIDX(ci)
  dob_enc bytea,                             -- ENC(b)
  is_adult boolean NOT NULL,
  nit_enc bytea NULL,                        -- ENC(b) self-reported, optional; never shared in v0 (§12.7)
  tier text NOT NULL DEFAULT 'verified' CHECK (tier = 'verified'),
  source text NOT NULL DEFAULT 'kyc_vendor' CHECK (source = 'kyc_vendor'),
  identity_check_id uuid NOT NULL,
  verified_at timestamptz NOT NULL
);
CREATE INDEX ON borrower_identity (ci_bidx);

CREATE TABLE borrower_business (                                             -- lender scope business:self_reported
  borrower_id uuid PRIMARY KEY REFERENCES borrowers (id),
  business_type text NOT NULL CHECK (business_type IN ('abarrotes', 'comida_preparada', 'ropa_textiles', 'verduras_frutas',
    'carne_pollo', 'servicios', 'artesania', 'otro')),
  business_desc_enc bytea,                   -- ENC(b)
  gremio_id uuid NULL REFERENCES gremios (id),
  market_label_enc bytea,                    -- ENC(b)
  years_operating smallint CHECK (years_operating BETWEEN 0 AND 80),
  tier text NOT NULL DEFAULT 'self_reported' CHECK (tier = 'self_reported'),
  updated_at timestamptz NOT NULL DEFAULT app_now()
);

CREATE TABLE borrower_credentials (
  borrower_id uuid PRIMARY KEY REFERENCES borrowers (id),
  pin_hash text NOT NULL CHECK (pin_hash LIKE '$argon2id$%'),   -- PHC argon2id (§5.5)
  pin_pepper_version smallint NOT NULL,
  pin_set_at timestamptz NOT NULL,
  failed_count smallint NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  lock_level smallint NOT NULL DEFAULT 0 CHECK (lock_level BETWEEN 0 AND 3),
  locked_until timestamptz,
  last_failed_at timestamptz,
  requires_recovery boolean NOT NULL DEFAULT false
);

CREATE TABLE borrower_devices (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  device_hash bytea NOT NULL,                -- HMAC(device key, cookie secret)
  status text NOT NULL CHECK (status IN ('cooling_off', 'trusted', 'revoked')),
  first_device boolean NOT NULL,
  bound_at timestamptz NOT NULL,
  consent_capable_at timestamptz NOT NULL,   -- bound_at if first device, else bound_at + 24 h
  label text,
  ua_family text,
  staff_marked boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz,
  revoked_at timestamptz,
  revoke_reason text,
  UNIQUE (borrower_id, device_hash),
  CHECK (first_device OR consent_capable_at >= bound_at + interval '24 hours')    -- 24 h cooling-off floor (NN-4)
);
CREATE INDEX ON borrower_devices (device_hash);
CREATE UNIQUE INDEX borrower_devices_one_first ON borrower_devices (borrower_id) WHERE first_device;   -- only the signup device skips cooling-off

CREATE TABLE device_events (                                                 -- 90 d
  id bigserial PRIMARY KEY,
  device_hash bytea NOT NULL,
  borrower_id uuid,
  event text NOT NULL CHECK (event IN ('signup_started', 'otp_sent', 'login', 'login_failed', 'bound', 'consent_granted',
    'consent_blocked', 'recovery')),
  ip_hmac bytea,
  occurred_at timestamptz NOT NULL
);
CREATE INDEX ON device_events (device_hash, event, occurred_at);

CREATE TABLE borrower_passkeys (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  device_id uuid NOT NULL REFERENCES borrower_devices (id) ON DELETE CASCADE,
  credential_id bytea NOT NULL UNIQUE,
  public_key bytea NOT NULL,
  sign_count bigint NOT NULL DEFAULT 0,
  aaguid text,
  backed_up boolean,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

CREATE TABLE borrower_webauthn_challenges (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL,
  device_id uuid NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('register', 'authenticate')),
  challenge bytea NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE TABLE borrower_sessions (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  device_id uuid NOT NULL REFERENCES borrower_devices (id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE,
  auth_method text NOT NULL CHECK (auth_method IN ('pin', 'passkey', 'otp+pin')),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  last_seen_at timestamptz,
  idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  ua_family text,
  revoked_at timestamptz,
  revoke_reason text,
  CHECK (absolute_expires_at <= created_at + interval '12 hours')
);
CREATE INDEX ON borrower_sessions (borrower_id);

CREATE TABLE auth_flows (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('signup', 'login_new_device', 'recovery', 'phone_change')),
  flow_token_hash bytea NOT NULL UNIQUE,
  phone_bidx bytea,
  phone_enc bytea,                           -- ENC(s:otp)
  device_hash bytea,
  borrower_id uuid NULL,
  state text NOT NULL CHECK (state IN ('phone', 'otp_sent', 'otp_ok', 'pin', 'done', 'abandoned')),
  otp_challenge_id uuid,
  acquisition jsonb,                         -- {channel, ref}
  created_at timestamptz NOT NULL DEFAULT app_now(),
  expires_at timestamptz NOT NULL,           -- +2 h
  completed_at timestamptz,
  ip_hmac bytea,
  CHECK (expires_at <= created_at + interval '2 hours')
);

CREATE TABLE otp_challenges (
  id uuid PRIMARY KEY,
  purpose text NOT NULL CHECK (purpose IN ('signup', 'login_new_device', 'step_up', 'phone_change', 'recovery')),
  phone_bidx bytea NOT NULL,
  phone_enc bytea NOT NULL,                  -- ENC(s:otp); purged at 24 h
  channel text NOT NULL CHECK (channel IN ('whatsapp', 'sms')),
  code_hmac bytea NOT NULL,                  -- codeHmac('otp:' + id, code)
  borrower_id uuid,
  flow_id uuid,
  step_up_id uuid,
  attempts smallint NOT NULL DEFAULT 0,
  max_attempts smallint NOT NULL DEFAULT 5,
  sends smallint NOT NULL DEFAULT 1,
  last_sent_at timestamptz,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  ip_hmac bytea
);
CREATE INDEX ON otp_challenges (phone_bidx, created_at);

CREATE TABLE step_up_challenges (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  session_id uuid NOT NULL REFERENCES borrower_sessions (id) ON DELETE CASCADE,
  device_id uuid NOT NULL REFERENCES borrower_devices (id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('consent.grant', 'pull.authorize', 'phone.change', 'certificate.download', 'data.export',
    'account.delete', 'pin.change', 'passkey.register')),
  action_hash bytea NOT NULL,                -- SHA-256(JCS({action, params}))
  summary_es text NOT NULL,
  return_to text NOT NULL CHECK (return_to LIKE '/s/%'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'pin_ok', 'completed', 'failed', 'expired')),
  pin_verified_at timestamptz,
  otp_challenge_id uuid,
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,           -- +10 min
  completed_at timestamptz,
  used_at timestamptz,
  CHECK (expires_at <= created_at + interval '10 minutes'),
  CHECK (status <> 'completed' OR (pin_verified_at IS NOT NULL AND otp_challenge_id IS NOT NULL AND completed_at IS NOT NULL)),
  CHECK (used_at IS NULL OR status = 'completed')                            -- a proof is consumed only after PIN + OTP
);

CREATE TABLE pin_proofs (                                                    -- written by PinService (app_auth); single use
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  device_id uuid NOT NULL REFERENCES borrower_devices (id) ON DELETE CASCADE,
  session_id uuid NULL REFERENCES borrower_sessions (id) ON DELETE CASCADE,
  purpose text NOT NULL CHECK (purpose IN ('consent.revoke', 'step_up', 'pin.change', 'deletion.cancel')),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,           -- +2 min
  used_at timestamptz,
  CHECK (expires_at <= created_at + interval '2 minutes')
);

CREATE TABLE recovery_cases (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  method text NOT NULL CHECK (method IN ('in_person_branch', 'in_person_gremio', 'liveness_repeat')),
  status text NOT NULL DEFAULT 'started' CHECK (status IN ('started', 'attested', 'liveness_passed', 'completed', 'failed', 'expired')),
  request_code_hmac bytea,                   -- codeHmac('recovery', code) shown on the borrower's new phone
  attested_by_user_id uuid,
  attested_org_id uuid,
  attested_at timestamptz,
  ci_bidx_match boolean,
  identity_check_id uuid,
  new_device_id uuid,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  expires_at timestamptz NOT NULL,
  completed_at timestamptz
);

CREATE TABLE phone_changes (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  new_phone_enc bytea,                       -- ENC(b)
  new_phone_bidx bytea,
  step_up_id uuid,
  otp_challenge_id uuid,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  completed_at timestamptz
);

CREATE TABLE staff_device_markers (
  id uuid PRIMARY KEY,
  marker_hash bytea NOT NULL UNIQUE,
  org_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  expires_at timestamptz NOT NULL,           -- +30 d
  revoked_at timestamptz
);

CREATE TABLE short_links (
  code text PRIMARY KEY CHECK (code ~ '^[0-9A-HJKMNP-TV-Z]{8}$'),            -- 8 Crockford chars, never 3 digits in a row
  borrower_id uuid NULL,
  target_path text NOT NULL CHECK (target_path ~ '^/(s|reclamos)/[A-Za-z0-9/_-]*$'),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  expires_at timestamptz NOT NULL,           -- +30 d
  last_used_at timestamptz,
  use_count int NOT NULL DEFAULT 0,
  CHECK (code !~ '[0-9]{3}')
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY,
  borrower_id uuid NULL,
  to_phone_enc bytea NOT NULL,               -- ENC(s:notify)
  to_phone_bidx bytea,
  channel text NOT NULL CHECK (channel IN ('whatsapp', 'sms')),
  template_id text NOT NULL,
  template_version int NOT NULL,
  params jsonb NOT NULL,                     -- typed safe params only
  rendered_text text NOT NULL                -- passed the guard (§17.3); DB backstop of the NN-10 guard below
    CHECK (char_length(rendered_text) <= 640 AND rendered_text !~ '[0-9]{7,}' AND rendered_text !~* 'bs\.?[[:space:]]*[0-9]'),
  short_link_code text,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'delivered', 'failed', 'blocked_by_guard')),
  guard_reason text,                         -- the guard's reason code when blocked (§17.3)
  attempts smallint NOT NULL DEFAULT 0,
  next_attempt_at timestamptz,
  provider text,
  provider_ref text,
  fallback_of uuid,
  dedupe_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  sent_at timestamptz,
  delivered_at timestamptz,
  CHECK (guard_reason IS NULL OR status = 'blocked_by_guard'),
  CHECK (jsonb_typeof(params) = 'object')
);
CREATE INDEX ON notifications (status, next_attempt_at);
CREATE INDEX ON notifications (borrower_id, created_at);

CREATE TABLE promoter_tickets (
  id uuid PRIMARY KEY,
  ticket_no text NOT NULL CHECK (ticket_no ~ '^[0-9]{4,6}$'),
  gremio_id uuid NOT NULL REFERENCES gremios (id),
  signup_day_id uuid NULL REFERENCES signup_days (id),
  promoter_user_id uuid NOT NULL,
  borrower_id uuid NULL,
  status_cached text NOT NULL DEFAULT 'issued' CHECK (status_cached IN ('issued', 'started', 'identity_pending', 'completed', 'expired')),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  linked_at timestamptz,
  UNIQUE (gremio_id, ticket_no)
);
