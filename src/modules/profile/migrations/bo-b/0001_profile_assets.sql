-- Business assets of a borrower (MVP, DESIGN §27.3): inventory, equipment and vehicles, self-reported. They feed the
-- lender's simple balance sheet and the collateral section of the credit memo, and are shared only under the
-- business:self_reported scope (same predicate as borrower_business). Values are encrypted with the borrower DEK.
CREATE TABLE profile_assets (
  id uuid PRIMARY KEY,
  borrower_id uuid NOT NULL REFERENCES borrowers (id),
  kind text NOT NULL CHECK (kind IN ('inventory', 'equipment', 'vehicle', 'other')),
  description_enc bytea NOT NULL,
  value_enc bytea NOT NULL,
  acquired_year smallint CHECK (acquired_year BETWEEN 1950 AND 2100),
  tier text NOT NULL DEFAULT 'self_reported' CHECK (tier = 'self_reported'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'deleted')),
  created_at timestamptz NOT NULL DEFAULT app_now()
);
CREATE INDEX profile_assets_borrower ON profile_assets (borrower_id) WHERE status = 'active';

ALTER TABLE profile_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE profile_assets FORCE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON profile_assets TO app_borrower;
GRANT SELECT ON profile_assets TO app_lender;
GRANT SELECT ON profile_assets TO app_staff;
GRANT SELECT, INSERT, UPDATE, DELETE ON profile_assets TO app_system;

CREATE POLICY app_borrower_select ON profile_assets FOR SELECT TO app_borrower USING (borrower_id = app_borrower_id());
CREATE POLICY app_borrower_insert ON profile_assets FOR INSERT TO app_borrower WITH CHECK (borrower_id = app_borrower_id() AND tier = 'self_reported');
CREATE POLICY app_borrower_update ON profile_assets FOR UPDATE TO app_borrower USING (borrower_id = app_borrower_id()) WITH CHECK (borrower_id = app_borrower_id());
CREATE POLICY app_lender_select ON profile_assets FOR SELECT TO app_lender USING ((lender_consent_covers(borrower_id, 'business', tier) AND access_logged(borrower_id)));
CREATE POLICY app_staff_select ON profile_assets FOR SELECT TO app_staff USING ((staff_can_access(borrower_id) AND access_logged(borrower_id)));
CREATE POLICY app_system_select ON profile_assets FOR SELECT TO app_system USING (true);
CREATE POLICY app_system_insert ON profile_assets FOR INSERT TO app_system WITH CHECK (true);
CREATE POLICY app_system_update ON profile_assets FOR UPDATE TO app_system USING (true) WITH CHECK (true);
CREATE POLICY app_system_delete ON profile_assets FOR DELETE TO app_system USING (true);

COMMENT ON TABLE profile_assets IS 'Self-reported business assets (inventory, equipment, vehicles) for the lender balance sheet and collateral';
COMMENT ON COLUMN profile_assets.id IS 'purpose=self-reported business assets;retention=life of account;class=financial;enc=none;lender_scope=business';
COMMENT ON COLUMN profile_assets.borrower_id IS 'purpose=self-reported business assets;retention=life of account;class=financial;enc=none;lender_scope=business';
COMMENT ON COLUMN profile_assets.kind IS 'purpose=self-reported business assets;retention=life of account;class=financial;enc=none;lender_scope=business';
COMMENT ON COLUMN profile_assets.description_enc IS 'purpose=self-reported business assets;retention=life of account;class=financial;enc=b;lender_scope=business';
COMMENT ON COLUMN profile_assets.value_enc IS 'purpose=self-reported business assets;retention=life of account;class=financial;enc=b;lender_scope=business';
COMMENT ON COLUMN profile_assets.acquired_year IS 'purpose=self-reported business assets;retention=life of account;class=financial;enc=none;lender_scope=business';
COMMENT ON COLUMN profile_assets.tier IS 'purpose=self-reported business assets;retention=life of account;class=financial;enc=none;lender_scope=business';
COMMENT ON COLUMN profile_assets.status IS 'purpose=self-reported business assets;retention=life of account;class=financial;enc=none;lender_scope=business';
COMMENT ON COLUMN profile_assets.created_at IS 'purpose=self-reported business assets;retention=life of account;class=financial;enc=none;lender_scope=business';
