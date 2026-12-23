-- Outputs (§4.4.7, §13, §14): signed income certificates, their public verifications and ceiling results.

CREATE TABLE certificates (
  id uuid PRIMARY KEY,
  public_id text NOT NULL UNIQUE CHECK (public_id ~ '^CRT-[0-9A-HJKMNP-TV-Z]{10}$'),
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  version int NOT NULL CHECK (version >= 1),
  issue_reason text NOT NULL CHECK (issue_reason IN ('borrower_request', 'consent_grant', 'rebuild')),
  snapshot_enc bytea NOT NULL,               -- ENC(b)
  snapshot_hash bytea NOT NULL,
  pdf_object_key text NOT NULL,
  pdf_sha256 bytea NOT NULL,
  signer text NOT NULL CHECK (signer IN ('dev_p12', 'agetic', 'private_certifier')),
  certified boolean NOT NULL,
  signer_cert_fingerprint text,
  public_summary jsonb NOT NULL,             -- {holder_initials:'J. M. Q.', ci_last3:'012'} - the only holder data /verificar shows
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,           -- issued_at + 30 d
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'revoked', 'superseded', 'shredded')),
  revoked_at timestamptz,
  superseded_by uuid,
  UNIQUE (borrower_id, version),
  CHECK (expires_at > issued_at)
);

CREATE TABLE certificate_verifications (                                     -- append-only; insert via public_verify_certificate()
  id uuid PRIMARY KEY,
  certificate_id uuid NOT NULL REFERENCES certificates (id),
  at timestamptz NOT NULL,
  result text NOT NULL CHECK (result IN ('authentic', 'expired', 'revoked', 'superseded', 'bad_code', 'locked')),
  channel text NOT NULL CHECK (channel IN ('web', 'json')),
  file_hash_checked boolean NOT NULL DEFAULT false,
  file_hash_match boolean,
  ip_hmac bytea,
  ua_family text
);
CREATE INDEX ON certificate_verifications (certificate_id, at);

CREATE TABLE ceiling_results (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  model_version text NOT NULL,
  params_version text NOT NULL REFERENCES ceiling_param_sets (version),
  inputs_hash bytea NOT NULL,
  inputs_enc bytea NOT NULL,                 -- ENC(b)
  outputs_enc bytea NOT NULL,                -- ENC(b)
  reason_codes text[] NOT NULL,
  computed_for text NOT NULL CHECK (computed_for IN ('borrower_view', 'lender_request', 'certificate', 'rebuild', 'recompute')),
  status text NOT NULL CHECK (status IN ('current', 'superseded')),
  computed_at timestamptz NOT NULL
);
CREATE INDEX ON ceiling_results (borrower_id, status);
