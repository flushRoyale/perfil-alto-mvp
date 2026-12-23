-- Documents (§4.4.4, §11). Originals are hashed at upload and stored write-once (NN-9); documents.sha256 is the
-- SHA-256 of the plaintext bytes and can never change (guard_columns, 0018).

CREATE TABLE upload_sessions (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  purpose text NOT NULL CHECK (purpose IN ('kyc_ci_front', 'kyc_ci_back', 'kyc_selfie', 'kyc_liveness_frame', 'document')),
  declared_size int NOT NULL CHECK (declared_size > 0),
  declared_type text NOT NULL,
  received_bytes int NOT NULL DEFAULT 0 CHECK (received_bytes >= 0),
  chunk_count int NOT NULL DEFAULT 0,
  staging_prefix text NOT NULL,
  upload_dek_wrapped bytea,                  -- per-upload DEK (staging)
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'complete', 'consumed', 'expired')),
  sha256 bytea,
  sniffed_type text CHECK (sniffed_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  created_at timestamptz NOT NULL DEFAULT app_now(),
  expires_at timestamptz NOT NULL,           -- +24 h
  completed_at timestamptz,
  consumed_at timestamptz,
  CHECK (received_bytes <= declared_size)
);
CREATE INDEX ON upload_sessions (borrower_id, status);

CREATE TABLE documents (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  kind text NOT NULL CHECK (kind IN ('bank_statement', 'wallet_statement', 'obligation_evidence', 'other')),
  declared_issuer text,
  detected_issuer text,                      -- template id
  content_type text NOT NULL CHECK (content_type IN ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes int NOT NULL CHECK (size_bytes > 0),
  sha256 bytea NOT NULL CHECK (length(sha256) = 32),
  object_key text NOT NULL,
  dek_wrapped bytea NOT NULL,                -- per-object DEK wrapped by the borrower DEK
  display_object_key text,
  scan_status text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending', 'clean', 'infected', 'suspicious', 'error')),
  scan_signatures text[],
  forensics_status text NOT NULL DEFAULT 'pending' CHECK (forensics_status IN ('pending', 'pass', 'warn', 'fail', 'warn_accepted', 'rejected')),
  parse_status text NOT NULL DEFAULT 'pending' CHECK (parse_status IN ('pending', 'parsed', 'not_applicable', 'unsupported', 'failed', 'timeout')),
  period_start date,
  period_end date,
  account_ref_hmac bytea,
  status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'usable', 'unusable', 'superseded', 'shredded')),
  unusable_reason text,
  review_item_id uuid,
  uploaded_at timestamptz NOT NULL,
  processed_at timestamptz,
  UNIQUE (borrower_id, sha256)
);
CREATE INDEX ON documents (sha256);                                          -- cross-borrower duplicate detection (F12)

CREATE TABLE document_forensics (                                            -- append-only
  id uuid PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES documents (id),
  check_code text NOT NULL CHECK (check_code ~ '^F(0[1-9]|1[0-4])$'),
  result text NOT NULL CHECK (result IN ('pass', 'warn', 'fail', 'n/a')),
  detail jsonb NOT NULL DEFAULT '{}',       -- counts, producer family
  detail_enc bytea,                          -- ENC(b) author names etc.
  created_at timestamptz NOT NULL DEFAULT app_now(),
  UNIQUE (document_id, check_code)
);

CREATE TABLE statement_parses (
  id uuid PRIMARY KEY,
  document_id uuid NOT NULL UNIQUE REFERENCES documents (id),
  parser_id text NOT NULL,
  parser_version text NOT NULL,
  status text NOT NULL CHECK (status IN ('parsed', 'unsupported', 'failed', 'timeout')),
  period_start date,
  period_end date,
  totals_enc bytea,                          -- ENC(b) printed totals, balances
  result_enc bytea,                          -- ENC(b) parsed months + transactions + holder name (§11.9)
  tx_count int,
  qr_credit_count int,
  consistency jsonb,
  duration_ms int,
  created_at timestamptz NOT NULL DEFAULT app_now()
);

CREATE TABLE income_transactions (                                           -- 24 months rolling
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  source text NOT NULL CHECK (source IN ('bancoa_pull', 'statement_upload')),
  source_ref uuid,
  tx_date date NOT NULL,
  amount_enc bytea NOT NULL,                 -- ENC(b) centavos
  direction text NOT NULL CHECK (direction IN ('in', 'out')),
  channel text NOT NULL CHECK (channel IN ('qr', 'transfer', 'cash', 'card', 'other')),
  counterparty_hmac bytea,                   -- BIDX(counterparty)
  own_account_hmac bytea,
  created_at timestamptz NOT NULL DEFAULT app_now()
);
CREATE INDEX ON income_transactions (borrower_id, tx_date);
CREATE INDEX ON income_transactions (counterparty_hmac);
