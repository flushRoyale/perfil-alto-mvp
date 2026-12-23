-- BO-B triggers (§4.5, §4.7): forbid_mutation (append-only, raises even for the owner), guard_columns (column guard
-- + allowed status transitions), data_items_doc_gate (evidence eligibility, NN-9), review_two_person (F9) and
-- share_code_attempt (the /verificar bad-code lock).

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

-- Evidence eligibility (§11.1, NN-9), on data_items AND obligations: evidence = 'document_attached' needs a document of
-- the same borrower with scan_status = 'clean' and forensics_status IN ('pass','warn_accepted'). Checked when the
-- evidence is set (insert, or a change of the evidence columns).
CREATE FUNCTION data_items_doc_gate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.evidence = 'document_attached' AND (TG_OP = 'INSERT' OR NEW.evidence IS DISTINCT FROM OLD.evidence
       OR NEW.source_document_id IS DISTINCT FROM OLD.source_document_id) THEN
    IF NOT EXISTS (SELECT 1 FROM documents d WHERE d.id = NEW.source_document_id AND d.borrower_id = NEW.borrower_id
                   AND d.scan_status = 'clean' AND d.forensics_status IN ('pass', 'warn_accepted')) THEN
      RAISE EXCEPTION 'evidence needs a clean document that passed the checks' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Two-person rule (§15.5, F9): an adverse outcome resolves only with two distinct reviewers whose decisions equal it.
CREATE FUNCTION review_two_person() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_adverse boolean;
BEGIN
  IF NEW.status = 'resolved' AND OLD.status IS DISTINCT FROM 'resolved' THEN
    v_adverse := CASE NEW.queue
      WHEN 'identity' THEN NEW.outcome = 'reject'
      WHEN 'duplicate' THEN NEW.outcome = 'confirmed_duplicate'
      WHEN 'document' THEN NEW.outcome IN ('reject_unreadable', 'reject_forgery')
      WHEN 'correction' THEN NEW.outcome = 'reject'
      WHEN 'recovery' THEN NEW.outcome = 'reject'
      WHEN 'fraud' THEN NEW.outcome = 'confirm'
      ELSE false END;
    IF coalesce(v_adverse, false) AND NOT (NEW.first_reviewer_id IS NOT NULL AND NEW.second_reviewer_id IS NOT NULL
        AND NEW.first_reviewer_id <> NEW.second_reviewer_id AND NEW.first_decision = NEW.outcome AND NEW.second_decision = NEW.outcome) THEN
      RAISE EXCEPTION 'review: an adverse outcome needs two reviewers with equal decisions' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF OLD.status = 'resolved' AND NEW.status <> 'resolved' THEN
    RAISE EXCEPTION 'review: a resolved item cannot reopen' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

-- /verificar bad codes (§13.6): each bad attempt counts on the certificate's active code; 10 within 1 h lock it 1 h.
CREATE FUNCTION share_code_attempt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_recent int;
BEGIN
  SELECT count(*) INTO v_recent FROM certificate_verifications v
    WHERE v.certificate_id = NEW.certificate_id AND v.result = 'bad_code' AND v.at > NEW.at - interval '1 hour';
  UPDATE share_codes SET bad_attempts = bad_attempts + 1,
         locked_until = CASE WHEN v_recent >= 10 THEN NEW.at + interval '1 hour' ELSE locked_until END
    WHERE certificate_id = NEW.certificate_id AND purpose = 'certificate_verify' AND status = 'active';
  RETURN NEW;
END $$;

-- attach: append-only (§4.5) ----------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['audit_events', 'consent_ledger', 'ledger_checkpoints', 'consent_receipts', 'document_forensics',
      'lender_decisions', 'repayment_submissions', 'repayment_reports', 'review_actions', 'complaint_events',
      'certificate_verifications', 'legal_text_versions', 'ceiling_param_sets', 'shock_periods', 'benchmarks'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_mutation()', t || '_append_only', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_mutation()', t || '_no_truncate', t);
  END LOOP;
END $$;

-- attach: column guards (§4.5) ----------------------------------------------------------------------------------------
CREATE TRIGGER documents_guard BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION guard_columns(
  'scan_status,scan_signatures,forensics_status,parse_status,status,display_object_key,detected_issuer,period_start,period_end,account_ref_hmac,processed_at,review_item_id,unusable_reason',
  'status:processing>usable|unusable|shredded,usable>unusable|superseded|shredded,unusable>shredded,superseded>shredded;'
  'scan_status:pending>clean|infected|suspicious|error,error>clean|infected|suspicious;'
  'forensics_status:pending>pass|warn|fail,warn>warn_accepted|rejected,fail>rejected;'
  'parse_status:pending>parsed|not_applicable|unsupported|failed|timeout,failed>parsed|unsupported|timeout,timeout>parsed|unsupported|failed');
CREATE TRIGGER data_items_guard BEFORE UPDATE ON data_items FOR EACH ROW EXECUTE FUNCTION guard_columns(
  'status,flags,round_trip_excluded_enc',
  'status:active>superseded|disputed|deleted,disputed>active|superseded|deleted,superseded>deleted');
CREATE TRIGGER obligations_guard BEFORE UPDATE ON obligations FOR EACH ROW EXECUTE FUNCTION guard_columns(
  'status,flags,closed_at',
  'status:draft>active|deleted,active>closed|superseded|deleted,closed>superseded|deleted,superseded>deleted',
  'draft:status=draft');
CREATE TRIGGER identity_images_guard BEFORE UPDATE ON identity_images FOR EACH ROW EXECUTE FUNCTION guard_columns(
  'image_dek_wrapped:clear,deleted_at:set,legal_hold');
CREATE TRIGGER certificates_guard BEFORE UPDATE ON certificates FOR EACH ROW EXECUTE FUNCTION guard_columns(
  'status,revoked_at:set,superseded_by:set,public_summary:shred',
  'status:active>expired|revoked|superseded|shredded,expired>shredded,revoked>shredded,superseded>shredded');
CREATE TRIGGER identity_checks_guard BEFORE UPDATE ON identity_checks FOR EACH ROW EXECUTE FUNCTION guard_columns(
  'vendor,vendor_ref,liveness_mode,risk_level,risk_reasons,doc_result,doc_score,liveness_result,liveness_score,face_result,face_score,face_cluster_bidx,extracted_enc,extracted_ci_bidx,duplicate_signals,auto_outcome,final_decision,decision_reason_code,decided_by,review_item_id,status,vendor_attempts,next_retry_at,decided_at,media_deleted_at:set',
  '', 'frozen:status=decided');

-- attach: evidence gate, two-person rule, bad-code lock ---------------------------------------------------------------
CREATE TRIGGER data_items_doc_gate BEFORE INSERT OR UPDATE ON data_items FOR EACH ROW EXECUTE FUNCTION data_items_doc_gate();
CREATE TRIGGER obligations_doc_gate BEFORE INSERT OR UPDATE ON obligations FOR EACH ROW EXECUTE FUNCTION data_items_doc_gate();
CREATE TRIGGER review_items_two_person BEFORE UPDATE ON review_items FOR EACH ROW EXECUTE FUNCTION review_two_person();
CREATE TRIGGER certificate_verifications_attempt AFTER INSERT ON certificate_verifications FOR EACH ROW
  WHEN (NEW.result = 'bad_code') EXECUTE FUNCTION share_code_attempt();
