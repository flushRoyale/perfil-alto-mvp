-- Review queues, support cases and the emergency-access mirror (§4.4.9, §15.3-15.5). Adverse review outcomes need
-- two distinct reviewers with equal decisions (trigger review_two_person, 0018).

CREATE TABLE review_items (
  id uuid PRIMARY KEY,
  queue text NOT NULL CHECK (queue IN ('identity', 'document', 'fraud', 'duplicate', 'correction', 'recovery')),
  subject_type text NOT NULL,
  subject_id uuid NOT NULL,
  borrower_id uuid NOT NULL,
  priority smallint NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 5),
  reason_codes text[] NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'assigned', 'awaiting_second', 'resolved')),
  assigned_to uuid,
  assigned_at timestamptz,
  first_reviewer_id uuid,
  first_decision text,
  first_decided_at timestamptz,
  first_note_enc bytea,                      -- ENC(b)
  second_reviewer_id uuid,
  second_decision text,
  second_decided_at timestamptz,
  second_note_enc bytea,                     -- ENC(b)
  outcome text,
  sla_due_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  resolved_at timestamptz,
  CHECK (second_reviewer_id IS NULL OR second_reviewer_id <> first_reviewer_id),
  CHECK (status <> 'assigned' OR assigned_to IS NOT NULL),
  CHECK (status <> 'resolved' OR (outcome IS NOT NULL AND resolved_at IS NOT NULL))
);
CREATE INDEX ON review_items (queue, status, priority, created_at);
CREATE UNIQUE INDEX review_one_open ON review_items (queue, subject_type, subject_id) WHERE status <> 'resolved';   -- no duplicate open items

CREATE TABLE review_actions (                                                -- append-only
  id uuid PRIMARY KEY,
  review_item_id uuid NOT NULL REFERENCES review_items (id),
  staff_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('take', 'release', 'decide_first', 'decide_second', 'escalate')),
  decision text,
  note_enc bytea,                            -- ENC(b)
  at timestamptz NOT NULL
);
CREATE INDEX ON review_actions (review_item_id, at);

CREATE TABLE emergency_access_mirror (                                       -- BO-B copy of an active break-glass grant
  grant_id uuid PRIMARY KEY,                 -- = control emergency_access_grants.id
  staff_id uuid NOT NULL,
  borrower_ids uuid[] NOT NULL CHECK (cardinality(borrower_ids) BETWEEN 1 AND 25),
  activated_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK (expires_at <= activated_at + interval '2 hours')
);

CREATE TABLE support_codes (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  code_hmac bytea NOT NULL UNIQUE,           -- codeHmac('support', 6 digits)
  expires_at timestamptz NOT NULL,           -- +10 min
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT app_now(),
  CHECK (expires_at <= created_at + interval '10 minutes')
);

CREATE TABLE support_cases (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  staff_id uuid NOT NULL,
  opened_via text NOT NULL CHECK (opened_via IN ('support_code', 'complaint')),
  complaint_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opened_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,           -- +8 h
  closed_at timestamptz,
  CHECK (expires_at <= opened_at + interval '8 hours')
);
CREATE INDEX ON support_cases (staff_id, status);
