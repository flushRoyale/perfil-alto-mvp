-- Ledger functions (§4.7, §7.3-7.4, §18.3): the generic chain-link trigger, the audit append and the signed daily
-- checkpoints of both BO-B ledgers. record_hash = sha256(prev_hash || sha256(payload_canonical)); the payload is the
-- UTF-8 JCS of the flat event (§5.8). EXECUTE grants: 0028_grants.

-- Generic chain link check; TG_ARGV[0] = ledger name. SECURITY DEFINER so app roles never touch ledger_heads.
CREATE FUNCTION chain_link_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE h ledger_heads%ROWTYPE;
BEGIN
  SELECT * INTO h FROM ledger_heads WHERE ledger = TG_ARGV[0] FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ledger %: no head', TG_ARGV[0] USING ERRCODE = 'P0001'; END IF;
  IF NEW.seq <> h.last_seq + 1 THEN RAISE EXCEPTION 'ledger %: bad seq', TG_ARGV[0] USING ERRCODE = 'P0001'; END IF;
  IF NEW.prev_hash <> h.head_hash THEN RAISE EXCEPTION 'ledger %: fork', TG_ARGV[0] USING ERRCODE = 'P0001'; END IF;
  IF NEW.record_hash <> sha256(NEW.prev_hash || sha256(NEW.payload_canonical)) THEN
    RAISE EXCEPTION 'ledger %: bad hash', TG_ARGV[0] USING ERRCODE = 'P0001';
  END IF;
  UPDATE ledger_heads SET last_seq = NEW.seq, head_hash = NEW.record_hash, updated_at = app_now() WHERE ledger = TG_ARGV[0];
  RETURN NEW;
END $$;

-- Audit append (EXECUTE: every app role). The app sends the event as jsonb AND its JCS bytes; they must agree, the
-- key set is fixed, the actor must be the caller (or 'system' without an id), a borrower can only log about itself,
-- and the reason text ciphertext (ENC(s:audit)) is bound into the payload by its SHA-256.
CREATE FUNCTION audit_append(p_event jsonb, p_payload bytea, p_reason_text_enc bytea DEFAULT NULL)
RETURNS TABLE (o_seq bigint, o_hash bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_seq bigint; v_prev bytea; v_hash bytea;
  v_role text := current_setting('role', true);
  v_keys text[];
  v_actor_type text := p_event->>'actor_type';
  v_actor uuid := (p_event->>'actor_id')::uuid;
  v_subject uuid := (p_event->>'subject_borrower_id')::uuid;
BEGIN
  IF p_event IS NULL OR p_payload IS NULL OR convert_from(p_payload, 'UTF8')::jsonb IS DISTINCT FROM p_event THEN
    RAISE EXCEPTION 'audit: payload/event mismatch' USING ERRCODE = 'P0001';
  END IF;
  SELECT array_agg(k ORDER BY k COLLATE "C") INTO v_keys FROM jsonb_object_keys(p_event) k;
  IF v_keys IS DISTINCT FROM ARRAY['action', 'actor_id', 'actor_label', 'actor_org_id', 'actor_type', 'category', 'consent_id',
      'data_scopes', 'details', 'event_id', 'ip_hmac', 'occurred_at', 'outcome', 'purpose_code', 'reason_code',
      'reason_text_enc_sha256', 'request_id', 'resource_id', 'resource_type', 'subject_borrower_id', 'ua_family', 'v',
      'visibility_hold_until', 'visible_to_borrower']::text[] THEN
    RAISE EXCEPTION 'audit: unexpected event keys' USING ERRCODE = 'P0001';
  END IF;
  IF p_event->'v' IS DISTINCT FROM '1'::jsonb THEN RAISE EXCEPTION 'audit: bad version' USING ERRCODE = 'P0001'; END IF;
  IF (p_event->>'reason_text_enc_sha256') IS DISTINCT FROM (CASE WHEN p_reason_text_enc IS NULL THEN NULL ELSE encode(sha256(p_reason_text_enc), 'hex') END) THEN
    RAISE EXCEPTION 'audit: reason text mismatch' USING ERRCODE = 'P0001';
  END IF;
  IF NOT (v_actor_type = 'system' AND v_actor IS NULL) THEN
    IF (v_role = 'app_borrower' AND NOT (v_actor_type = 'borrower' AND v_actor = app_borrower_id()))
       OR (v_role = 'app_lender' AND NOT (v_actor_type IN ('lender_user', 'api_client') AND v_actor = app_uuid('actor_id')
            AND (p_event->>'actor_org_id')::uuid IS NOT DISTINCT FROM app_lender_id()))
       OR (v_role = 'app_staff' AND NOT (v_actor_type = 'staff' AND v_actor = app_staff_id()))
       OR (v_role = 'app_public' AND v_actor_type NOT IN ('public', 'promoter'))
       OR (v_role = 'app_auth' AND v_actor_type NOT IN ('borrower', 'public')) THEN
      RAISE EXCEPTION 'audit: actor is not the caller' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF v_role = 'app_borrower' AND v_subject IS DISTINCT FROM app_borrower_id() AND v_subject IS NOT NULL THEN
    RAISE EXCEPTION 'audit: a borrower logs only about itself' USING ERRCODE = 'P0001';
  END IF;
  SELECT last_seq + 1, head_hash INTO v_seq, v_prev FROM ledger_heads WHERE ledger = 'audit' FOR UPDATE;
  v_hash := sha256(v_prev || sha256(p_payload));
  INSERT INTO audit_events (seq, event_id, occurred_at, recorded_at, category, action, outcome, actor_type, actor_id, actor_org_id,
    actor_label, subject_borrower_id, consent_id, purpose_code, data_scopes, resource_type, resource_id, reason_code,
    reason_text_enc, request_id, ip_hmac, ua_family, visible_to_borrower, visibility_hold_until, details, payload_canonical,
    prev_hash, record_hash)
  VALUES (v_seq, (p_event->>'event_id')::uuid, (p_event->>'occurred_at')::timestamptz, app_now(), p_event->>'category',
    p_event->>'action', p_event->>'outcome', v_actor_type, v_actor, (p_event->>'actor_org_id')::uuid, p_event->>'actor_label',
    v_subject, (p_event->>'consent_id')::uuid, p_event->>'purpose_code',
    ARRAY(SELECT jsonb_array_elements_text(p_event->'data_scopes')), p_event->>'resource_type', p_event->>'resource_id',
    p_event->>'reason_code', p_reason_text_enc, p_event->>'request_id', b64url_decode(p_event->>'ip_hmac'), p_event->>'ua_family',
    (p_event->>'visible_to_borrower')::boolean, (p_event->>'visibility_hold_until')::timestamptz, p_event->'details',
    p_payload, v_prev, v_hash);
  RETURN QUERY SELECT v_seq, v_hash;
END $$;

-- Daily checkpoint (EXECUTE: app_system). p_payload = JCS({ledger, plane, period_date, first_seq, last_seq,
-- record_count, head_hash, segment_sha256, prev_checkpoint_hash, created_at, key_id}); the Ed25519 signature is made
-- by the app. The DB checks contiguity (one checkpoint per day, no gaps), the previous checkpoint hash and the head
-- at last_seq.
CREATE FUNCTION checkpoint_append(p_ledger text, p_payload bytea, p_signature bytea)
RETURNS TABLE (o_period_date date, o_checkpoint_hash bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c jsonb := convert_from(p_payload, 'UTF8')::jsonb;
  v_keys text[];
  h ledger_heads%ROWTYPE;
  prev ledger_checkpoints%ROWTYPE;
  v_first bigint; v_last bigint; v_count bigint; v_head bytea; v_prev_hash bytea;
  v_zero bytea := '\x0000000000000000000000000000000000000000000000000000000000000000'::bytea;
  v_date date := (c->>'period_date')::date;
BEGIN
  IF p_ledger NOT IN ('audit', 'consent') THEN RAISE EXCEPTION 'checkpoint: unknown ledger %', p_ledger USING ERRCODE = 'P0001'; END IF;
  SELECT array_agg(k ORDER BY k COLLATE "C") INTO v_keys FROM jsonb_object_keys(c) k;
  IF v_keys IS DISTINCT FROM ARRAY['created_at', 'first_seq', 'head_hash', 'key_id', 'last_seq', 'ledger', 'period_date', 'plane',
      'prev_checkpoint_hash', 'record_count', 'segment_sha256']::text[] OR c->>'ledger' IS DISTINCT FROM p_ledger THEN
    RAISE EXCEPTION 'checkpoint: bad payload' USING ERRCODE = 'P0001';
  END IF;
  IF p_signature IS NULL OR length(p_signature) <> 64 THEN RAISE EXCEPTION 'checkpoint: bad signature size' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO h FROM ledger_heads WHERE ledger = p_ledger FOR UPDATE;
  SELECT * INTO prev FROM ledger_checkpoints WHERE ledger = p_ledger ORDER BY period_date DESC LIMIT 1;
  IF FOUND THEN
    IF v_date <> prev.period_date + 1 THEN RAISE EXCEPTION 'checkpoint: period gap' USING ERRCODE = 'P0001'; END IF;
    v_first := prev.last_seq + 1;
    v_prev_hash := sha256(prev.payload_canonical);
  ELSE
    v_first := 1;
    v_prev_hash := v_zero;
  END IF;
  v_last := (c->>'last_seq')::bigint;
  v_count := (c->>'record_count')::bigint;
  IF (c->>'first_seq')::bigint <> v_first OR v_last < v_first - 1 OR v_last > h.last_seq OR v_count <> v_last - v_first + 1 THEN
    RAISE EXCEPTION 'checkpoint: bad seq range' USING ERRCODE = 'P0001';
  END IF;
  IF decode(c->>'prev_checkpoint_hash', 'hex') IS DISTINCT FROM v_prev_hash THEN
    RAISE EXCEPTION 'checkpoint: bad previous checkpoint hash' USING ERRCODE = 'P0001';
  END IF;
  IF v_last = 0 THEN
    v_head := v_zero;
  ELSIF p_ledger = 'audit' THEN
    SELECT record_hash INTO v_head FROM audit_events WHERE seq = v_last;
  ELSE
    SELECT record_hash INTO v_head FROM consent_ledger WHERE seq = v_last;
  END IF;
  IF decode(c->>'head_hash', 'hex') IS DISTINCT FROM v_head THEN RAISE EXCEPTION 'checkpoint: head mismatch' USING ERRCODE = 'P0001'; END IF;
  INSERT INTO ledger_checkpoints (ledger, period_date, last_seq, head_hash, record_count, prev_checkpoint_hash, payload_canonical,
    signature, key_id, object_key, created_at)
  VALUES (p_ledger, v_date, v_last, v_head, v_count, v_prev_hash, p_payload, p_signature, c->>'key_id',
    (c->>'plane') || '/' || p_ledger || '/' || (c->>'period_date') || '.jsonl', (c->>'created_at')::timestamptz);
  RETURN QUERY SELECT v_date, sha256(p_payload);
END $$;

CREATE TRIGGER audit_events_chain BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION chain_link_check('audit');
CREATE TRIGGER consent_ledger_chain BEFORE INSERT ON consent_ledger FOR EACH ROW EXECUTE FUNCTION chain_link_check('consent');
