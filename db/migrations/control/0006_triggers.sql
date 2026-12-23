-- Control-plane triggers (§4.5, §4.7, §15.1): forbid_mutation (append-only, raises even for the owner),
-- guard_columns (column guard + allowed status transitions) and sod_check (separation of duties on org_users).

-- Append-only tables: BEFORE UPDATE OR DELETE (row) and BEFORE TRUNCATE (statement).
CREATE FUNCTION forbid_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% refused)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'P0001';
END $$;

-- Column guard. TG_ARGV[0]: comma-separated column rules, each `col` (free), `col:set` (NULL -> value only),
-- `col:clear` (value -> NULL only) or `col:shred` (only to '{}' together with status = 'shredded').
-- TG_ARGV[1]: allowed transitions `col:from>to|to,from>to;col2:…` (changes not listed raise).
-- TG_ARGV[2]: optional mode `draft:<col>=<value>` (every column mutable while OLD.col = value) or
-- `frozen:<col>=<value>` (while OLD.col = value only the :set / :clear columns may change).
-- Any other changed column raises. Generated columns are skipped (they are NULL in BEFORE triggers).
CREATE FUNCTION guard_columns() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  o jsonb := to_jsonb(OLD);
  n jsonb := to_jsonb(NEW);
  v_rules text[] := CASE WHEN TG_NARGS > 0 AND TG_ARGV[0] <> '' THEN string_to_array(TG_ARGV[0], ',') ELSE '{}'::text[] END;
  v_trans text := CASE WHEN TG_NARGS > 1 THEN TG_ARGV[1] ELSE '' END;
  v_mode text := CASE WHEN TG_NARGS > 2 THEN TG_ARGV[2] ELSE '' END;
  v_free text[] := '{}'; v_set text[] := '{}'; v_clear text[] := '{}'; v_shred text[] := '{}';
  v_generated text[];
  v_frozen boolean := false;
  r text; k text; spec text; pair text; v_col text; v_kind text; v_ok boolean;
  v_mode_kind text; v_mode_col text; v_mode_val text;
BEGIN
  FOREACH r IN ARRAY v_rules LOOP
    v_col := split_part(r, ':', 1); v_kind := split_part(r, ':', 2);
    CASE v_kind
      WHEN '' THEN v_free := v_free || v_col;
      WHEN 'set' THEN v_set := v_set || v_col;
      WHEN 'clear' THEN v_clear := v_clear || v_col;
      WHEN 'shred' THEN v_shred := v_shred || v_col;
      ELSE RAISE EXCEPTION 'guard_columns: bad rule %', r;
    END CASE;
  END LOOP;
  IF v_mode <> '' THEN
    v_mode_kind := split_part(v_mode, ':', 1);
    v_mode_col := split_part(split_part(v_mode, ':', 2), '=', 1);
    v_mode_val := split_part(split_part(v_mode, ':', 2), '=', 2);
    IF v_mode_kind = 'draft' AND (o->>v_mode_col) = v_mode_val THEN RETURN NEW; END IF;
    IF v_mode_kind = 'frozen' AND (o->>v_mode_col) = v_mode_val THEN v_frozen := true; END IF;
  END IF;
  SELECT coalesce(array_agg(attname::text), '{}') INTO v_generated
    FROM pg_attribute WHERE attrelid = TG_RELID AND attgenerated <> '' AND NOT attisdropped;
  FOR k IN SELECT jsonb_object_keys(n) LOOP
    CONTINUE WHEN (o->k) IS NOT DISTINCT FROM (n->k) OR k = ANY (v_generated);
    IF k = ANY (v_set) THEN
      IF (o->k) <> 'null'::jsonb THEN
        RAISE EXCEPTION 'guard_columns: %.% can only be set once', TG_TABLE_NAME, k USING ERRCODE = 'P0001';
      END IF;
    ELSIF k = ANY (v_clear) THEN
      IF (n->k) <> 'null'::jsonb THEN
        RAISE EXCEPTION 'guard_columns: %.% can only be cleared', TG_TABLE_NAME, k USING ERRCODE = 'P0001';
      END IF;
    ELSIF k = ANY (v_shred) THEN
      IF (n->k) <> '{}'::jsonb OR (n->>'status') IS DISTINCT FROM 'shredded' THEN
        RAISE EXCEPTION 'guard_columns: %.% changes only when shredded', TG_TABLE_NAME, k USING ERRCODE = 'P0001';
      END IF;
    ELSIF k = ANY (v_free) AND NOT v_frozen THEN
      NULL;
    ELSE
      RAISE EXCEPTION 'guard_columns: %.% is immutable', TG_TABLE_NAME, k USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
  IF v_trans <> '' THEN
    FOREACH spec IN ARRAY string_to_array(v_trans, ';') LOOP
      v_col := split_part(spec, ':', 1);
      CONTINUE WHEN (o->>v_col) IS NOT DISTINCT FROM (n->>v_col);
      v_ok := false;
      FOREACH pair IN ARRAY string_to_array(split_part(spec, ':', 2), ',') LOOP
        IF split_part(pair, '>', 1) = (o->>v_col) AND (n->>v_col) = ANY (string_to_array(split_part(pair, '>', 2), '|')) THEN
          v_ok := true;
        END IF;
      END LOOP;
      IF NOT v_ok THEN
        RAISE EXCEPTION 'guard_columns: %.% cannot change from % to %', TG_TABLE_NAME, v_col, o->>v_col, n->>v_col
          USING ERRCODE = 'P0001';
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;

-- Separation of duties (§15.1, SOD_CONFLICTS in src/contracts/vocab.ts): role kinds never mix across org kinds, the
-- conflict pairs never meet in one role set, and only a security officer can be the security owner.
CREATE FUNCTION sod_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_kind text;
  v_pairs text[][] := ARRAY[
    ARRAY['engineer', 'verification_reviewer'], ARRAY['engineer', 'support_agent'], ARRAY['engineer', 'field_agent'],
    ARRAY['engineer', 'compliance_officer'], ARRAY['engineer', 'platform_admin'], ARRAY['engineer', 'security_officer'],
    ARRAY['security_officer', 'verification_reviewer'], ARRAY['security_officer', 'support_agent'],
    ARRAY['security_officer', 'field_agent'], ARRAY['security_officer', 'platform_admin'],
    ARRAY['platform_admin', 'verification_reviewer'], ARRAY['platform_admin', 'support_agent'],
    ARRAY['lender_admin', 'loan_officer'], ARRAY['lender_admin', 'risk_manager']];
  i int;
BEGIN
  SELECT kind INTO v_kind FROM orgs WHERE id = NEW.org_id;
  IF v_kind IS NULL THEN RAISE EXCEPTION 'sod: unknown org' USING ERRCODE = 'P0001'; END IF;
  IF (v_kind = 'platform' AND NOT NEW.roles <@ ARRAY['verification_reviewer', 'support_agent', 'field_agent', 'engineer',
        'security_officer', 'compliance_officer', 'platform_admin']::text[])
     OR (v_kind = 'lender' AND NOT NEW.roles <@ ARRAY['loan_officer', 'risk_manager', 'lender_admin']::text[])
     OR (v_kind = 'gremio' AND NOT NEW.roles <@ ARRAY['gremio_promoter']::text[]) THEN
    RAISE EXCEPTION 'sod: roles do not belong to a % org', v_kind USING ERRCODE = 'P0001';
  END IF;
  FOR i IN 1 .. array_length(v_pairs, 1) LOOP
    IF NEW.roles @> ARRAY[v_pairs[i][1], v_pairs[i][2]] THEN
      RAISE EXCEPTION 'sod: % and % cannot be held together', v_pairs[i][1], v_pairs[i][2] USING ERRCODE = 'P0001';
    END IF;
  END LOOP;
  IF NEW.security_owner AND NOT ('security_officer' = ANY (NEW.roles)) THEN
    RAISE EXCEPTION 'sod: the security owner must be a security officer' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

-- attach ---------------------------------------------------------------------------------------------------------------
CREATE TRIGGER audit_events_append_only BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER ledger_checkpoints_append_only BEFORE UPDATE OR DELETE ON ledger_checkpoints FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER ledger_checkpoints_no_truncate BEFORE TRUNCATE ON ledger_checkpoints FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER launch_gate_evidence_append_only BEFORE UPDATE OR DELETE ON launch_gate_evidence FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER launch_gate_evidence_no_truncate BEFORE TRUNCATE ON launch_gate_evidence FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER incident_events_append_only BEFORE UPDATE OR DELETE ON incident_events FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER incident_events_no_truncate BEFORE TRUNCATE ON incident_events FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation();

CREATE TRIGGER org_users_sod BEFORE INSERT OR UPDATE OF roles, org_id, security_owner ON org_users
  FOR EACH ROW EXECUTE FUNCTION sod_check();

CREATE TRIGGER settings_change_requests_guard BEFORE UPDATE ON settings_change_requests FOR EACH ROW EXECUTE FUNCTION guard_columns(
  'approved_by:set,approved_at:set,rejected_by:set,rejected_at:set,reject_note:set,status,applied_at:set',
  'status:pending>approved|rejected|expired,approved>applied|expired');
CREATE TRIGGER emergency_access_grants_guard BEFORE UPDATE ON emergency_access_grants FOR EACH ROW EXECUTE FUNCTION guard_columns(
  'approver_id:set,status,decided_at:set,activated_at:set,expires_at:set,revoked_at:set,post_review_by:set,post_review_at:set,post_review_note:set',
  'status:requested>approved|denied|expired,approved>active|expired|revoked,active>expired|revoked');
CREATE TRIGGER access_reviews_guard BEFORE UPDATE ON access_reviews FOR EACH ROW EXECUTE FUNCTION guard_columns(
  'status,completed_by:set,cosigned_by:set,completed_at:set', 'status:open>completed');
CREATE TRIGGER access_review_items_guard BEFORE UPDATE ON access_review_items FOR EACH ROW EXECUTE FUNCTION guard_columns(
  'decision:set,decided_by:set,decided_at:set,note');
