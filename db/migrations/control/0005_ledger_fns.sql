-- Control-plane ledger functions (§4.7, §7.3, §18.3): the audit hash chain and signed daily checkpoints.
-- record_hash = sha256(prev_hash || sha256(payload_canonical)); payload = UTF-8 JCS of the flat event (§5.8).
-- Also: the pre-auth lookups that ctl_public may use instead of table grants (§4.6 control table).

-- base64url (no padding) -> bytea; NULL stays NULL; anything else raises (called only inside definer functions).
CREATE FUNCTION b64url_decode(p text) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = public AS $$
BEGIN
  IF p IS NULL THEN RETURN NULL; END IF;
  IF p !~ '^[A-Za-z0-9_-]*$' THEN RAISE EXCEPTION 'b64url: bad input' USING ERRCODE = '22023'; END IF;
  RETURN decode(translate(p, '-_', '+/') || repeat('=', (4 - length(p) % 4) % 4), 'base64');
END $$;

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

-- Audit append (EXECUTE: every control role). The app sends the event as jsonb AND its JCS bytes; they must agree,
-- the key set is fixed, and the actor must be the caller (or 'system' without id). Control events never name a
-- borrower (§3.3).
CREATE FUNCTION audit_append(p_event jsonb, p_payload bytea) RETURNS TABLE (o_seq bigint, o_hash bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_seq bigint; v_prev bytea; v_hash bytea;
  v_role text := current_setting('role', true);
  v_keys text[];
  v_actor_type text := p_event->>'actor_type';
  v_actor uuid := (p_event->>'actor_id')::uuid;
BEGIN
  IF p_event IS NULL OR p_payload IS NULL OR convert_from(p_payload, 'UTF8')::jsonb IS DISTINCT FROM p_event THEN
    RAISE EXCEPTION 'audit: payload/event mismatch' USING ERRCODE = 'P0001';
  END IF;
  SELECT array_agg(k ORDER BY k COLLATE "C") INTO v_keys FROM jsonb_object_keys(p_event) k;
  IF v_keys IS DISTINCT FROM ARRAY['action', 'actor_id', 'actor_label', 'actor_org_id', 'actor_type', 'category', 'consent_id',
      'data_scopes', 'details', 'event_id', 'ip_hmac', 'occurred_at', 'outcome', 'purpose_code', 'reason_code', 'request_id',
      'resource_id', 'resource_type', 'ua_family', 'v', 'visibility_hold_until', 'visible_to_borrower']::text[] THEN
    RAISE EXCEPTION 'audit: unexpected event keys' USING ERRCODE = 'P0001';
  END IF;
  IF p_event->'v' IS DISTINCT FROM '1'::jsonb THEN RAISE EXCEPTION 'audit: bad version' USING ERRCODE = 'P0001'; END IF;
  -- the actor is the caller, or the system itself (§4.6: definer functions validate rows against the claims)
  IF NOT (v_actor_type = 'system' AND v_actor IS NULL) THEN
    IF v_role = 'ctl_org' AND NOT (v_actor_type IN ('lender_user', 'staff', 'promoter')
         AND v_actor = app_uuid('org_user_id') AND (p_event->>'actor_org_id')::uuid IS NOT DISTINCT FROM app_uuid('org_id')) THEN
      RAISE EXCEPTION 'audit: actor is not the caller' USING ERRCODE = 'P0001';
    ELSIF v_role = 'ctl_public' AND v_actor_type NOT IN ('public', 'lender_user', 'staff', 'promoter') THEN
      RAISE EXCEPTION 'audit: actor not allowed for ctl_public' USING ERRCODE = 'P0001';
    ELSIF v_role = 'ctl_gateway' AND v_actor_type <> 'api_client' THEN
      RAISE EXCEPTION 'audit: actor not allowed for ctl_gateway' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  SELECT last_seq + 1, head_hash INTO v_seq, v_prev FROM ledger_heads WHERE ledger = 'audit' FOR UPDATE;
  v_hash := sha256(v_prev || sha256(p_payload));
  INSERT INTO audit_events (seq, event_id, occurred_at, recorded_at, category, action, outcome, actor_type, actor_id, actor_org_id,
    actor_label, consent_id, purpose_code, data_scopes, resource_type, resource_id, reason_code, request_id, ip_hmac, ua_family,
    visible_to_borrower, visibility_hold_until, details, payload_canonical, prev_hash, record_hash)
  VALUES (v_seq, (p_event->>'event_id')::uuid, (p_event->>'occurred_at')::timestamptz, app_now(), p_event->>'category',
    p_event->>'action', p_event->>'outcome', v_actor_type, v_actor, (p_event->>'actor_org_id')::uuid, p_event->>'actor_label',
    (p_event->>'consent_id')::uuid, p_event->>'purpose_code',
    ARRAY(SELECT jsonb_array_elements_text(p_event->'data_scopes')), p_event->>'resource_type', p_event->>'resource_id',
    p_event->>'reason_code', p_event->>'request_id', b64url_decode(p_event->>'ip_hmac'), p_event->>'ua_family',
    (p_event->>'visible_to_borrower')::boolean, (p_event->>'visibility_hold_until')::timestamptz, p_event->'details',
    p_payload, v_prev, v_hash);
  RETURN QUERY SELECT v_seq, v_hash;
END $$;

-- Daily checkpoint (EXECUTE: ctl_system). p_payload = JCS({ledger, plane, period_date, first_seq, last_seq, record_count,
-- head_hash, segment_sha256, prev_checkpoint_hash, created_at, key_id}); the Ed25519 signature is made by the app.
-- The DB checks contiguity (one checkpoint per day, no gaps), the previous checkpoint hash and the head at last_seq.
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
  IF p_ledger <> 'audit' THEN RAISE EXCEPTION 'checkpoint: unknown ledger %', p_ledger USING ERRCODE = 'P0001'; END IF;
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
  IF v_last = 0 THEN v_head := v_zero; ELSE SELECT record_hash INTO v_head FROM audit_events WHERE seq = v_last; END IF;
  IF decode(c->>'head_hash', 'hex') IS DISTINCT FROM v_head THEN RAISE EXCEPTION 'checkpoint: head mismatch' USING ERRCODE = 'P0001'; END IF;
  INSERT INTO ledger_checkpoints (ledger, period_date, last_seq, head_hash, record_count, prev_checkpoint_hash, payload_canonical,
    signature, key_id, object_key, created_at)
  VALUES (p_ledger, v_date, v_last, v_head, v_count, v_prev_hash, p_payload, p_signature, c->>'key_id',
    (c->>'plane') || '/' || p_ledger || '/' || (c->>'period_date') || '.jsonl', (c->>'created_at')::timestamptz);
  RETURN QUERY SELECT v_date, sha256(p_payload);
END $$;

-- pre-auth lookups for ctl_public (invite links and WebAuthn challenges; no table grants, §4.6) -------------------
CREATE FUNCTION org_invite_lookup(p_token_hash bytea)
RETURNS TABLE (invite_id uuid, org_id uuid, org_kind text, email text, roles text[], branch_id uuid, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT i.id, i.org_id, o.kind, i.email, i.roles, i.branch_id, i.expires_at
  FROM org_invites i JOIN orgs o ON o.id = i.org_id
  WHERE i.token_hash = p_token_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > app_now()
    AND o.status = 'active'
$$;

CREATE FUNCTION webauthn_challenge_lookup(p_challenge_id uuid)
RETURNS TABLE (id uuid, purpose text, org_user_id uuid, invite_id uuid, app text, challenge bytea, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.id, c.purpose, c.org_user_id, c.invite_id, c.app, c.challenge, c.expires_at
  FROM webauthn_challenges c WHERE c.id = p_challenge_id AND c.used_at IS NULL AND c.expires_at > app_now()
$$;

CREATE TRIGGER audit_events_chain BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION chain_link_check('audit');

GRANT EXECUTE ON FUNCTION audit_append(jsonb, bytea) TO ctl_public, ctl_org, ctl_gateway, ctl_system;
GRANT EXECUTE ON FUNCTION checkpoint_append(text, bytea, bytea) TO ctl_system;
GRANT EXECUTE ON FUNCTION org_invite_lookup(bytea), webauthn_challenge_lookup(uuid) TO ctl_public;
