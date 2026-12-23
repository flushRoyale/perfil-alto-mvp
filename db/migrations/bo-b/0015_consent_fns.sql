-- Consent ledger functions (§4.7, §7.1-7.5, NN-1, NN-8). Records are JCS payloads (§7.2) that the app canonicalizes;
-- the database checks that the jsonb and the bytes agree, maps the record to the columns, chains it under the
-- ledger_heads('consent') lock and projects it into consent_state. Only the borrower can grant (EXECUTE on
-- consent_append_grant: app_borrower only); the definer functions re-check every claim. EXECUTE grants: 0028.

-- Inserts one ledger record (seq/prev/hash like audit_append). Internal: no role may execute it directly.
CREATE FUNCTION consent_insert_internal(p_record jsonb, p_payload bytea, p_event_type text)
RETURNS TABLE (o_seq bigint, o_hash bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_seq bigint; v_prev bytea; v_hash bytea; v_keys text[]; v_scopes text[]; v_occ timestamptz;
  v_state consent_state%ROWTYPE;
BEGIN
  IF p_record IS NULL OR p_payload IS NULL OR convert_from(p_payload, 'UTF8')::jsonb IS DISTINCT FROM p_record THEN
    RAISE EXCEPTION 'consent: payload/record mismatch' USING ERRCODE = 'P0001';
  END IF;
  SELECT array_agg(k ORDER BY k COLLATE "C") INTO v_keys FROM jsonb_object_keys(p_record) k;
  IF v_keys IS DISTINCT FROM ARRAY['actor', 'borrower_id', 'confirmation', 'consent_id', 'direction', 'draft_hash', 'duration',
      'event_type', 'lender', 'occurred_at', 'parent_consent_id', 'purpose', 'reason_code', 'record_id', 'scopes', 'text', 'v']::text[] THEN
    RAISE EXCEPTION 'consent: unexpected record keys' USING ERRCODE = 'P0001';
  END IF;
  IF p_record->'v' IS DISTINCT FROM '1'::jsonb OR p_record->>'event_type' IS DISTINCT FROM p_event_type THEN
    RAISE EXCEPTION 'consent: bad version or event type' USING ERRCODE = 'P0001';
  END IF;
  IF jsonb_typeof(p_record->'confirmation') <> 'object' OR jsonb_typeof(p_record->'lender') <> 'object'
     OR jsonb_typeof(p_record->'purpose') <> 'object' OR jsonb_typeof(p_record->'text') <> 'object'
     OR jsonb_typeof(p_record->'actor') <> 'object' OR jsonb_typeof(p_record->'scopes') <> 'array' THEN
    RAISE EXCEPTION 'consent: malformed record' USING ERRCODE = 'P0001';
  END IF;
  v_scopes := ARRAY(SELECT jsonb_array_elements_text(p_record->'scopes'));
  IF v_scopes IS DISTINCT FROM ARRAY(SELECT d.x FROM (SELECT DISTINCT s AS x FROM unnest(v_scopes) s) d ORDER BY d.x COLLATE "C") THEN
    RAISE EXCEPTION 'consent: scopes must be sorted and unique' USING ERRCODE = 'P0001';
  END IF;
  v_occ := (p_record->>'occurred_at')::timestamptz;
  IF v_occ < app_now() - interval '5 minutes' OR v_occ > app_now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'consent: occurred_at too far from now' USING ERRCODE = 'P0001';
  END IF;
  IF p_event_type = 'granted' THEN
    IF EXISTS (SELECT 1 FROM consent_state WHERE consent_id = (p_record->>'consent_id')::uuid) THEN
      RAISE EXCEPTION 'consent: already granted' USING ERRCODE = 'P0001';
    END IF;
    IF (p_record->'duration'->>'expires_at')::timestamptz IS NULL OR (p_record->'duration'->>'expires_at')::timestamptz <= v_occ THEN
      RAISE EXCEPTION 'consent: bad expiry' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    SELECT * INTO v_state FROM consent_state WHERE consent_id = (p_record->>'consent_id')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'consent: unknown consent' USING ERRCODE = 'P0001'; END IF;
    IF v_state.borrower_id IS DISTINCT FROM (p_record->>'borrower_id')::uuid OR v_state.lender_id IS DISTINCT FROM (p_record->'lender'->>'id')::uuid
       OR v_state.direction IS DISTINCT FROM p_record->>'direction' OR v_state.purpose_code IS DISTINCT FROM p_record->'purpose'->>'code'
       OR v_state.parent_consent_id IS DISTINCT FROM (p_record->>'parent_consent_id')::uuid
       OR v_state.application_ref IS DISTINCT FROM p_record->'purpose'->>'application_ref' THEN
      RAISE EXCEPTION 'consent: record does not match the consent' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  SELECT last_seq + 1, head_hash INTO v_seq, v_prev FROM ledger_heads WHERE ledger = 'consent' FOR UPDATE;
  v_hash := sha256(v_prev || sha256(p_payload));
  INSERT INTO consent_ledger (seq, record_id, consent_id, event_type, direction, borrower_id, lender_id, parent_consent_id,
    purpose_code, purpose_text_es, application_ref, scope_tokens, duration_days, one_application, expires_at, text_version,
    text_sha256, confirmation, actor_type, reason_code, occurred_at, recorded_at, payload_canonical, prev_hash, record_hash)
  VALUES (v_seq, (p_record->>'record_id')::uuid, (p_record->>'consent_id')::uuid, p_event_type, p_record->>'direction',
    (p_record->>'borrower_id')::uuid, (p_record->'lender'->>'id')::uuid, (p_record->>'parent_consent_id')::uuid,
    p_record->'purpose'->>'code', p_record->'purpose'->>'text_es', p_record->'purpose'->>'application_ref', v_scopes,
    (p_record->'duration'->>'days')::smallint, (p_record->'duration'->>'one_application')::boolean,
    (p_record->'duration'->>'expires_at')::timestamptz, p_record->'text'->>'version', decode(p_record->'text'->>'sha256', 'hex'),
    p_record->'confirmation', p_record->'actor'->>'type', p_record->>'reason_code', v_occ, app_now(), p_payload, v_prev, v_hash);
  RETURN QUERY SELECT v_seq, v_hash;
END $$;

-- Grant: EXECUTE granted ONLY to app_borrower (NN-8). Requires a completed, unexpired step-up of this borrower, session
-- and device whose action hash equals the record's draft hash; a consent-capable own device (time-based; never
-- staff-marked); an active account without a consent hold; and no grant by this device for another borrower within 30
-- days (CS1). Children (repayment_reporting / rebuild_referral) are accepted only in the parent's transaction, under
-- the same step-up. An assisted request named in the confirmation becomes 'granted'.
CREATE FUNCTION consent_append_grant(p_record jsonb, p_payload bytea) RETURNS TABLE (o_seq bigint, o_hash bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE su step_up_challenges%ROWTYPE; dev borrower_devices%ROWTYPE; v_request uuid;
BEGIN
  IF app_claim('actor_type') IS DISTINCT FROM 'borrower' OR app_borrower_id() IS NULL THEN
    RAISE EXCEPTION 'consent: only the borrower can grant' USING ERRCODE = 'P0001';
  END IF;
  IF (p_record->>'borrower_id')::uuid IS DISTINCT FROM app_borrower_id() OR p_record->'actor'->>'type' IS DISTINCT FROM 'borrower'
     OR (p_record->'actor'->>'id')::uuid IS DISTINCT FROM app_borrower_id() THEN
    RAISE EXCEPTION 'consent: borrower mismatch' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO su FROM step_up_challenges WHERE id = app_uuid('step_up_id') FOR UPDATE;
  IF su.id IS NULL OR su.borrower_id <> app_borrower_id() OR su.status <> 'completed'
     OR su.action <> (CASE WHEN p_record->'purpose'->>'code' = 'bancoa_data_pull' THEN 'pull.authorize' ELSE 'consent.grant' END)
     OR su.expires_at <= app_now() OR su.device_id IS DISTINCT FROM app_uuid('device_id') OR su.session_id IS DISTINCT FROM app_uuid('session_id')
     OR encode(su.action_hash, 'hex') IS DISTINCT FROM p_record->>'draft_hash'
     OR p_record->'confirmation'->>'step_up_id' IS DISTINCT FROM su.id::text THEN
    RAISE EXCEPTION 'consent: step-up invalid' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO dev FROM borrower_devices WHERE id = app_uuid('device_id');
  -- consent capability is time-based; 'cooling_off' is only a display state (§6.1)
  IF dev.id IS NULL OR dev.borrower_id <> app_borrower_id() OR dev.status = 'revoked' OR dev.consent_capable_at > app_now() OR dev.staff_marked THEN
    RAISE EXCEPTION 'consent: device not allowed' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM borrowers b WHERE b.id = app_borrower_id() AND (b.consent_hold_until > app_now() OR b.status <> 'active')) THEN
    RAISE EXCEPTION 'consent: account on hold' USING ERRCODE = 'P0001';
  END IF;
  -- CS1 (§7.17) needs other borrowers' rows, so it is checked here (app_borrower sees only its own rows)
  IF EXISTS (SELECT 1 FROM device_events e WHERE e.device_hash = dev.device_hash AND e.event = 'consent_granted'
             AND e.borrower_id <> app_borrower_id() AND e.occurred_at > app_now() - interval '30 days') THEN
    RAISE EXCEPTION 'consent: device velocity' USING ERRCODE = 'P0001';
  END IF;
  IF p_record->>'parent_consent_id' IS NULL THEN
    -- one step-up per confirmation screen: the parent consumes it
    IF su.used_at IS NOT NULL THEN RAISE EXCEPTION 'consent: step-up already used' USING ERRCODE = 'P0001'; END IF;
    UPDATE step_up_challenges SET used_at = app_now() WHERE id = su.id;
    INSERT INTO device_events (device_hash, borrower_id, event, occurred_at) VALUES (dev.device_hash, app_borrower_id(), 'consent_granted', app_now());
    v_request := (p_record->'confirmation'->'assisted'->>'request_id')::uuid;
    IF v_request IS NOT NULL THEN
      UPDATE consent_requests SET status = 'granted', consent_id = (p_record->>'consent_id')::uuid, resolved_at = app_now()
        WHERE id = v_request AND status = 'claimed' AND claimed_by_borrower_id = app_borrower_id()
          AND lender_id = (p_record->'lender'->>'id')::uuid;
      IF NOT FOUND THEN RAISE EXCEPTION 'consent: request not claimed by this borrower' USING ERRCODE = 'P0001'; END IF;
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM consent_ledger l WHERE l.consent_id = (p_record->>'parent_consent_id')::uuid
        AND l.event_type = 'granted' AND l.borrower_id = app_borrower_id() AND l.xmin = pg_current_xact_id()::xid
        AND l.confirmation->>'step_up_id' = su.id::text) THEN
    RAISE EXCEPTION 'consent: child without parent' USING ERRCODE = 'P0001';
  END IF;
  RETURN QUERY SELECT * FROM consent_insert_internal(p_record, p_payload, 'granted');
END $$;

-- Revoke (app_borrower): reason 'borrower_request' needs claim pin_proof_id naming an unused, unexpired pin_proofs row
-- of this borrower + device with purpose 'consent.revoke' (consumed here) - PIN only, no OTP, no cooling-off
-- restriction. Reason 'abuse_report' (CS5, §7.17) needs only the valid session: a safety action is never harder.
CREATE FUNCTION consent_append_revoke(p_record jsonb, p_payload bytea) RETURNS TABLE (o_seq bigint, o_hash bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF app_claim('actor_type') IS DISTINCT FROM 'borrower' OR app_borrower_id() IS NULL THEN
    RAISE EXCEPTION 'consent: only the borrower can revoke here' USING ERRCODE = 'P0001';
  END IF;
  IF (p_record->>'borrower_id')::uuid IS DISTINCT FROM app_borrower_id() OR p_record->'actor'->>'type' IS DISTINCT FROM 'borrower'
     OR (p_record->'actor'->>'id')::uuid IS DISTINCT FROM app_borrower_id() THEN
    RAISE EXCEPTION 'consent: borrower mismatch' USING ERRCODE = 'P0001';
  END IF;
  IF p_record->>'reason_code' = 'borrower_request' THEN
    UPDATE pin_proofs SET used_at = app_now()
      WHERE id = app_uuid('pin_proof_id') AND borrower_id = app_borrower_id() AND device_id = app_uuid('device_id')
        AND purpose = 'consent.revoke' AND used_at IS NULL AND expires_at > app_now();
    IF NOT FOUND THEN RAISE EXCEPTION 'consent: PIN proof invalid' USING ERRCODE = 'P0001'; END IF;
  ELSIF p_record->>'reason_code' IS DISTINCT FROM 'abuse_report' THEN
    RAISE EXCEPTION 'consent: bad revoke reason' USING ERRCODE = 'P0001';
  END IF;
  RETURN QUERY SELECT * FROM consent_insert_internal(p_record, p_payload, 'revoked');
END $$;

-- Completion by the lender (app_lender): a loan_evaluation consent needs a final (approved|rejected) decision on its
-- application (reason 'final_decision'); a rebuild_referral child needs a referral created in this transaction
-- (reason 'referral_created').
CREATE FUNCTION consent_append_completed(p_record jsonb, p_payload bytea) RETURNS TABLE (o_seq bigint, o_hash bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_consent uuid := (p_record->>'consent_id')::uuid; v_purpose text := p_record->'purpose'->>'code';
BEGIN
  IF app_lender_id() IS NULL OR (p_record->'lender'->>'id')::uuid IS DISTINCT FROM app_lender_id()
     OR p_record->'actor'->>'type' NOT IN ('lender_user', 'api_client') OR (p_record->'actor'->>'id')::uuid IS DISTINCT FROM app_uuid('actor_id') THEN
    RAISE EXCEPTION 'consent: lender mismatch' USING ERRCODE = 'P0001';
  END IF;
  IF v_purpose = 'loan_evaluation' AND p_record->>'reason_code' = 'final_decision' THEN
    IF NOT EXISTS (SELECT 1 FROM lender_decisions d JOIN loan_applications a ON a.id = d.application_id
                   WHERE a.consent_id = v_consent AND a.lender_id = app_lender_id() AND d.decision IN ('approved', 'rejected')) THEN
      RAISE EXCEPTION 'consent: no final decision' USING ERRCODE = 'P0001';
    END IF;
  ELSIF v_purpose = 'rebuild_referral' AND p_record->>'reason_code' = 'referral_created' THEN
    IF NOT EXISTS (SELECT 1 FROM referrals r WHERE r.referral_consent_id = v_consent AND r.lender_id = app_lender_id()
                   AND r.xmin = pg_current_xact_id()::xid) THEN
      RAISE EXCEPTION 'consent: no referral in this transaction' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    RAISE EXCEPTION 'consent: lender cannot complete this consent' USING ERRCODE = 'P0001';
  END IF;
  RETURN QUERY SELECT * FROM consent_insert_internal(p_record, p_payload, 'completed');
END $$;

-- System events (app_system): ('expired','expiry') once expires_at has passed; ('revoked', abuse_report |
-- account_deletion | device_compromise); and for children ('completed','loan_closed') and ('expired','no_loan') (§7.5).
CREATE FUNCTION consent_append_system(p_record jsonb, p_payload bytea) RETURNS TABLE (o_seq bigint, o_hash bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_ev text := p_record->>'event_type'; v_reason text := p_record->>'reason_code';
  v_child boolean := p_record->>'parent_consent_id' IS NOT NULL;
  v_purpose text := p_record->'purpose'->>'code';
BEGIN
  IF p_record->'actor'->>'type' IS DISTINCT FROM 'system' THEN RAISE EXCEPTION 'consent: actor must be system' USING ERRCODE = 'P0001'; END IF;
  IF v_ev = 'expired' AND v_reason = 'expiry' THEN
    IF NOT EXISTS (SELECT 1 FROM consent_state s WHERE s.consent_id = (p_record->>'consent_id')::uuid AND s.expires_at <= app_now()) THEN
      RAISE EXCEPTION 'consent: not yet expired' USING ERRCODE = 'P0001';
    END IF;
  ELSIF v_ev = 'revoked' AND v_reason IN ('abuse_report', 'account_deletion', 'device_compromise') THEN
    NULL;
  ELSIF v_child AND v_purpose = 'repayment_reporting' AND ((v_ev = 'completed' AND v_reason = 'loan_closed') OR (v_ev = 'expired' AND v_reason = 'no_loan')) THEN
    NULL;
  ELSE
    RAISE EXCEPTION 'consent: system event not allowed (%/%)', v_ev, v_reason USING ERRCODE = 'P0001';
  END IF;
  RETURN QUERY SELECT * FROM consent_insert_internal(p_record, p_payload, v_ev);
END $$;

-- Ends the active children of a revoked parent with database-built 'revoked' records (actor system, the parent's
-- reason, confirmation {method:'system', cascade_of}) canonicalized by jcs_text().
CREATE FUNCTION consent_end_children(p_parent uuid, p_reason text, p_at timestamptz) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r record; v_rec jsonb; v_n int := 0;
BEGIN
  FOR r IN SELECT s.consent_id, convert_from(l.payload_canonical, 'UTF8')::jsonb AS granted
           FROM consent_state s JOIN consent_ledger l ON l.seq = s.granted_seq
           WHERE s.parent_consent_id = p_parent AND s.status = 'active' ORDER BY s.granted_seq LOOP
    v_rec := r.granted || jsonb_build_object(
      'record_id', uuidv7()::text, 'event_type', 'revoked', 'reason_code', p_reason, 'occurred_at', iso_ms(p_at),
      'actor', jsonb_build_object('type', 'system', 'id', NULL),
      'confirmation', jsonb_build_object('method', 'system', 'cascade_of', p_parent::text));
    PERFORM consent_insert_internal(v_rec, convert_to(jcs_text(v_rec), 'UTF8'), 'revoked');
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;

-- Projection (AFTER INSERT ON consent_ledger): the only writer of consent_state. Every end event revokes the
-- consent's access tokens; revocation of a parent also ends its children (completion of the parent does not).
CREATE FUNCTION consent_project() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.event_type = 'granted' THEN
    INSERT INTO consent_state (consent_id, borrower_id, lender_id, direction, parent_consent_id, purpose_code, application_ref,
      scope_tokens, text_version, status, granted_at, expires_at, ended_at, end_reason, granted_seq, last_seq)
    VALUES (NEW.consent_id, NEW.borrower_id, NEW.lender_id, NEW.direction, NEW.parent_consent_id, NEW.purpose_code,
      NEW.application_ref, NEW.scope_tokens, NEW.text_version, 'active', NEW.occurred_at, NEW.expires_at, NULL, NULL, NEW.seq, NEW.seq);
  ELSE
    UPDATE consent_state SET status = CASE NEW.event_type WHEN 'revoked' THEN 'revoked' WHEN 'expired' THEN 'expired' ELSE 'completed' END,
      ended_at = NEW.occurred_at, end_reason = NEW.reason_code, last_seq = NEW.seq
      WHERE consent_id = NEW.consent_id AND status = 'active';
    IF NOT FOUND THEN RAISE EXCEPTION 'consent % is not active', NEW.consent_id USING ERRCODE = 'P0001'; END IF;
    UPDATE lender_access_tokens SET revoked_at = NEW.occurred_at WHERE consent_id = NEW.consent_id AND revoked_at IS NULL;
    IF NEW.event_type = 'revoked' THEN
      PERFORM consent_end_children(NEW.consent_id, NEW.reason_code, NEW.occurred_at);
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER consent_ledger_project AFTER INSERT ON consent_ledger FOR EACH ROW EXECUTE FUNCTION consent_project();
