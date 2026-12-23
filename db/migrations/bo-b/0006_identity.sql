-- Identity verification (§4.4.3, §12). Raw images live in the kyc-raw bucket with per-image DEKs destroyed at purge
-- (NN-7); identity_checks keeps the match result and vendor reference.

CREATE TABLE identity_checks (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  attempt_no smallint NOT NULL CHECK (attempt_no >= 1),
  purpose text NOT NULL CHECK (purpose IN ('onboarding', 'recovery')),
  vendor text,
  vendor_ref text,
  liveness_mode text NOT NULL DEFAULT 'passive' CHECK (liveness_mode IN ('passive', 'active')),
  risk_level text CHECK (risk_level IN ('low', 'high')),
  risk_reasons text[] NOT NULL DEFAULT '{}',
  doc_result text CHECK (doc_result IN ('authentic', 'suspicious', 'unreadable')),
  doc_score numeric(4,3),
  liveness_result text CHECK (liveness_result IN ('pass', 'fail', 'inconclusive')),
  liveness_score numeric(4,3),
  face_result text CHECK (face_result IN ('match', 'no_match', 'inconclusive')),
  face_score numeric(4,3),
  face_cluster_bidx bytea,                   -- HMAC of the vendor face cluster id
  extracted_enc bytea,                       -- ENC(b) {fullName, ci, dob, expiry}
  extracted_ci_bidx bytea,
  duplicate_signals jsonb NOT NULL DEFAULT '[]',   -- [{kind:'ci'|'face'|'phone'|'device', other_borrower_id}]
  auto_outcome text CHECK (auto_outcome IN ('verified', 'review', 'retry')),
  final_decision text CHECK (final_decision IN ('verified', 'rejected', 'retry')),
  decision_reason_code text,
  decided_by text CHECK (decided_by IN ('auto', 'review')),
  review_item_id uuid,
  status text NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'media_uploaded', 'submitted', 'vendor_pending', 'decided')),
  vendor_attempts smallint NOT NULL DEFAULT 0,
  next_retry_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  decided_at timestamptz,
  media_delete_after timestamptz NOT NULL,
  media_deleted_at timestamptz,
  CHECK (status <> 'decided' OR (final_decision IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (jsonb_typeof(duplicate_signals) = 'array'),
  UNIQUE (borrower_id, attempt_no)
);
CREATE INDEX ON identity_checks (extracted_ci_bidx);
CREATE INDEX ON identity_checks (face_cluster_bidx);

CREATE TABLE identity_images (
  id uuid PRIMARY KEY,
  identity_check_id uuid NOT NULL REFERENCES identity_checks (id),
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  kind text NOT NULL CHECK (kind IN ('ci_front', 'ci_back', 'selfie', 'liveness_frame')),
  object_key text NOT NULL,
  sha256 bytea NOT NULL,
  size_bytes int NOT NULL CHECK (size_bytes > 0),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png')),
  image_dek_wrapped bytea NULL,              -- per-image DEK wrapped by the borrower DEK; destroyed at purge
  created_at timestamptz NOT NULL DEFAULT app_now(),
  delete_after timestamptz NOT NULL,         -- check created + 90 d (legal hold extends)
  legal_hold boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  CHECK (deleted_at IS NULL OR image_dek_wrapped IS NULL)
);
CREATE INDEX ON identity_images (delete_after) WHERE deleted_at IS NULL;

CREATE TABLE duplicate_cases (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('ci', 'face', 'phone', 'device', 'document')),
  borrower_ids uuid[] NOT NULL CHECK (cardinality(borrower_ids) >= 2),
  identity_check_id uuid,
  document_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'confirmed_duplicate', 'not_duplicate')),
  review_item_id uuid,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  resolved_at timestamptz
);
