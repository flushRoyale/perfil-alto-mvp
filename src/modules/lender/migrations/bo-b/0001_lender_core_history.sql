-- The lender's OWN repayment history with a borrower, from its core-banking system (DESIGN §27.3 "payment history"):
-- loans that predate the platform cannot have platform consents or repayment reports, so the lender loads an extract.
-- It is the lender's data, shown only to that lender, and only alongside an effective consent of the borrower and after
-- the access event of the same transaction (the same rule as the consented profile). Synthetic data in this MVP.
CREATE TABLE lender_core_history (
  id uuid PRIMARY KEY,
  lender_id uuid NOT NULL REFERENCES grantees (lender_id),
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  loan_ref text NOT NULL,
  period text NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),
  status text NOT NULL CHECK (status IN ('on_time', 'late', 'missed', 'reprogrammed_ds5630', 'paid_off')),
  days_late smallint NOT NULL DEFAULT 0 CHECK (days_late >= 0),
  source text NOT NULL DEFAULT 'core_banking_extract' CHECK (source IN ('core_banking_extract')),
  loaded_at timestamptz NOT NULL DEFAULT app_now(),
  UNIQUE (lender_id, loan_ref, period),
  CHECK (status <> 'late' OR days_late > 0)
);
CREATE INDEX lender_core_history_borrower ON lender_core_history (lender_id, borrower_id);

ALTER TABLE lender_core_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE lender_core_history FORCE ROW LEVEL SECURITY;

GRANT SELECT ON lender_core_history TO app_lender;
GRANT SELECT, INSERT ON lender_core_history TO app_system;

CREATE POLICY app_lender_select ON lender_core_history FOR SELECT TO app_lender
  USING (lender_id = app_lender_id() AND lender_consent_active(borrower_id) AND access_logged(borrower_id));
CREATE POLICY app_system_select ON lender_core_history FOR SELECT TO app_system USING (true);
CREATE POLICY app_system_insert ON lender_core_history FOR INSERT TO app_system WITH CHECK (true);

COMMENT ON TABLE lender_core_history IS 'The lender''s own repayment history with a borrower (core-banking extract), for its internal credit assessment';
COMMENT ON COLUMN lender_core_history.id IS 'purpose=lender own repayment history;retention=lender relationship;class=financial;enc=none;lender_scope=none';
COMMENT ON COLUMN lender_core_history.lender_id IS 'purpose=lender own repayment history;retention=lender relationship;class=financial;enc=none;lender_scope=none';
COMMENT ON COLUMN lender_core_history.borrower_id IS 'purpose=lender own repayment history;retention=lender relationship;class=financial;enc=none;lender_scope=none';
COMMENT ON COLUMN lender_core_history.loan_ref IS 'purpose=lender own repayment history;retention=lender relationship;class=financial;enc=none;lender_scope=none';
COMMENT ON COLUMN lender_core_history.period IS 'purpose=lender own repayment history;retention=lender relationship;class=financial;enc=none;lender_scope=none';
COMMENT ON COLUMN lender_core_history.status IS 'purpose=lender own repayment history;retention=lender relationship;class=financial;enc=none;lender_scope=none';
COMMENT ON COLUMN lender_core_history.days_late IS 'purpose=lender own repayment history;retention=lender relationship;class=financial;enc=none;lender_scope=none';
COMMENT ON COLUMN lender_core_history.source IS 'purpose=lender own repayment history;retention=lender relationship;class=financial;enc=none;lender_scope=none';
COMMENT ON COLUMN lender_core_history.loaded_at IS 'purpose=lender own repayment history;retention=lender relationship;class=financial;enc=none;lender_scope=none';
