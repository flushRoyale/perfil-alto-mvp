-- SECURITY DEFINER entry points (§4.6 "fn" cells and the outbox/infrastructure table): request transactions write
-- their side effects through these functions, never through table grants; each one validates the row against the
-- transaction's role and claims. EXECUTE grants: 0028_grants (policyMatrix.ts → BOB_MATRIX.functions).
-- bytea values inside jsonb arguments are lowercase hex strings.

-- ── outbox and infrastructure ─────────────────────────────────────────────────────────────────────────────────────
-- Domain event (transactional outbox, §20.5). EXECUTE: every app role.
CREATE FUNCTION event_emit(p_name text, p_payload jsonb, p_event_id uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid := coalesce(p_event_id, uuidv7());
BEGIN
  IF p_name IS NULL OR p_name !~ '^[a-z_]+(\.[a-z_]+)+$' THEN RAISE EXCEPTION 'event: bad name' USING ERRCODE = 'P0001'; END IF;
  IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' OR octet_length(p_payload::text) > 4096 THEN
    RAISE EXCEPTION 'event: bad payload' USING ERRCODE = 'P0001';
  END IF;
  IF current_setting('role', true) = 'app_borrower' AND p_payload ? 'borrower_id'
     AND (p_payload->>'borrower_id')::uuid IS DISTINCT FROM app_borrower_id() THEN
    RAISE EXCEPTION 'event: a borrower emits only about itself' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO domain_events (event_id, name, payload, occurred_at) VALUES (v_id, p_name, p_payload, app_now());
  RETURN v_id;
END $$;

-- Notification (+ its short link) rendered and guarded by the app (§17.2-17.3); the table CHECK is the NN-10 backstop.
-- A repeated dedupe_key returns the existing row. EXECUTE: every app role.
CREATE FUNCTION notify_enqueue(p jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid; v_borrower uuid := (p->>'borrower_id')::uuid; v_link jsonb := p->'short_link';
BEGIN
  IF current_setting('role', true) = 'app_borrower' AND v_borrower IS DISTINCT FROM app_borrower_id() THEN
    RAISE EXCEPTION 'notify: a borrower notifies only itself' USING ERRCODE = 'P0001';
  END IF;
  IF p->>'status' NOT IN ('queued', 'blocked_by_guard') THEN RAISE EXCEPTION 'notify: bad status' USING ERRCODE = 'P0001'; END IF;
  IF p->>'dedupe_key' IS NOT NULL THEN
    SELECT id INTO v_id FROM notifications WHERE dedupe_key = p->>'dedupe_key';
    IF FOUND THEN RETURN v_id; END IF;
  END IF;
  IF v_link IS NOT NULL AND jsonb_typeof(v_link) = 'object' THEN
    INSERT INTO short_links (code, borrower_id, target_path, created_at, expires_at)
    VALUES (v_link->>'code', v_borrower, v_link->>'target_path', app_now(), (v_link->>'expires_at')::timestamptz);
  END IF;
  INSERT INTO notifications (id, borrower_id, to_phone_enc, to_phone_bidx, channel, template_id, template_version, params,
    rendered_text, short_link_code, status, guard_reason, attempts, next_attempt_at, dedupe_key, created_at)
  VALUES ((p->>'id')::uuid, v_borrower, decode(p->>'to_phone_enc', 'hex'), decode(p->>'to_phone_bidx', 'hex'), p->>'channel',
    p->>'template_id', (p->>'template_version')::int, coalesce(p->'params', '{}'::jsonb), p->>'rendered_text',
    CASE WHEN v_link IS NOT NULL AND jsonb_typeof(v_link) = 'object' THEN v_link->>'code' END, p->>'status', p->>'guard_reason', 0,
    coalesce((p->>'next_attempt_at')::timestamptz, app_now()), p->>'dedupe_key', app_now())
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Webhook outbox row (§8.4), numbered per consent. EXECUTE: app_borrower, app_lender, app_system. The consent must be
-- this lender's (and the caller's, for a borrower); profile.updated only while it is effective (E7).
CREATE FUNCTION webhook_enqueue(p jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid; s consent_state%ROWTYPE; v_role text := current_setting('role', true); v_seq int;
BEGIN
  IF p->>'event_type' NOT IN ('consent.granted', 'consent.revoked', 'consent.expired', 'profile.updated') THEN
    RAISE EXCEPTION 'webhook: bad event type' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO s FROM consent_state WHERE consent_id = (p->>'consent_id')::uuid AND lender_id = (p->>'lender_id')::uuid FOR UPDATE;
  IF NOT FOUND OR (v_role = 'app_borrower' AND s.borrower_id IS DISTINCT FROM app_borrower_id())
     OR (v_role = 'app_lender' AND s.lender_id IS DISTINCT FROM app_lender_id()) THEN
    RAISE EXCEPTION 'webhook: consent does not match' USING ERRCODE = 'P0001';
  END IF;
  IF p->>'event_type' = 'profile.updated' AND NOT (s.status = 'active' AND s.expires_at > app_now()) THEN
    RAISE EXCEPTION 'webhook: consent not effective' USING ERRCODE = 'P0001';
  END IF;
  IF p->>'dedupe_key' IS NOT NULL THEN
    SELECT id INTO v_id FROM webhook_outbox WHERE dedupe_key = p->>'dedupe_key';
    IF FOUND THEN RETURN v_id; END IF;
  END IF;
  SELECT coalesce(max(consent_seq), 0) + 1 INTO v_seq FROM webhook_outbox WHERE consent_id = s.consent_id;
  INSERT INTO webhook_outbox (id, lender_id, event_id, event_type, consent_id, consent_seq, payload, dedupe_key, status, attempts,
    next_attempt_at, created_at)
  VALUES ((p->>'id')::uuid, s.lender_id, (p->>'event_id')::uuid, p->>'event_type', s.consent_id, v_seq,
    coalesce(p->'payload', '{}'::jsonb), p->>'dedupe_key', 'pending', 0, app_now(), app_now())
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Signed consent receipt (§7.13); the Ed25519 signature is made by the app beforehand. EXECUTE: app_borrower,
-- app_lender, app_system. ledger_seq must name a ledger row of the same consent and event (and of the caller).
CREATE FUNCTION receipt_append(p jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid; l consent_ledger%ROWTYPE; v_role text := current_setting('role', true); v_payload jsonb;
BEGIN
  SELECT * INTO l FROM consent_ledger WHERE seq = (p->>'ledger_seq')::bigint;
  IF NOT FOUND OR l.consent_id IS DISTINCT FROM (p->>'consent_id')::uuid OR l.event_type IS DISTINCT FROM p->>'event_type'
     OR l.borrower_id IS DISTINCT FROM (p->>'borrower_id')::uuid
     OR (v_role = 'app_borrower' AND l.borrower_id IS DISTINCT FROM app_borrower_id())
     OR (v_role = 'app_lender' AND l.lender_id IS DISTINCT FROM app_lender_id()) THEN
    RAISE EXCEPTION 'receipt: ledger row does not match' USING ERRCODE = 'P0001';
  END IF;
  v_payload := convert_from(decode(p->>'payload', 'hex'), 'UTF8')::jsonb;
  IF v_payload->>'consent_id' IS DISTINCT FROM l.consent_id::text OR (v_payload->>'ledger_seq')::bigint IS DISTINCT FROM l.seq
     OR v_payload->>'record_hash' IS DISTINCT FROM encode(l.record_hash, 'hex') OR v_payload->>'receipt_code' IS DISTINCT FROM p->>'receipt_code' THEN
    RAISE EXCEPTION 'receipt: payload does not match the ledger row' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO consent_receipts (id, receipt_code, consent_id, ledger_seq, event_type, borrower_id, payload_canonical, signature,
    key_id, notification_id, created_at)
  VALUES ((p->>'id')::uuid, p->>'receipt_code', l.consent_id, l.seq, l.event_type, l.borrower_id, decode(p->>'payload', 'hex'),
    decode(p->>'signature', 'hex'), p->>'key_id', (p->>'notification_id')::uuid, app_now())
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Token bucket (§19.6, §16.3) on the app clock. EXECUTE: every app role; the key prefix must match the role.
CREATE FUNCTION rate_take(p_key text, p_capacity int, p_refill_per_sec double precision, p_cost int DEFAULT 1)
RETURNS TABLE (allowed boolean, retry_after_s int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_role text := current_setting('role', true); v_now timestamptz := app_now(); b rate_limit_buckets%ROWTYPE; v_tokens double precision;
  v_prefix text := CASE v_role WHEN 'app_auth' THEN 'auth:' WHEN 'app_borrower' THEN 'brw:' WHEN 'app_lender' THEN 'lnd:'
    WHEN 'app_staff' THEN 'stf:' WHEN 'app_public' THEN 'pub:' ELSE '' END;
BEGIN
  IF p_key IS NULL OR left(p_key, length(v_prefix)) <> v_prefix OR length(p_key) > 200 THEN
    RAISE EXCEPTION 'rate: key prefix does not match the role' USING ERRCODE = 'P0001';
  END IF;
  IF p_capacity < 1 OR p_refill_per_sec <= 0 OR p_cost < 1 THEN RAISE EXCEPTION 'rate: bad bucket' USING ERRCODE = 'P0001'; END IF;
  INSERT INTO rate_limit_buckets (bucket_key, tokens, capacity, refill_per_sec, updated_at)
    VALUES (p_key, p_capacity, p_capacity, p_refill_per_sec, v_now) ON CONFLICT (bucket_key) DO NOTHING;
  SELECT * INTO b FROM rate_limit_buckets WHERE bucket_key = p_key FOR UPDATE;
  v_tokens := least(p_capacity::double precision,
    b.tokens + greatest(0, extract(epoch FROM (v_now - b.updated_at))) * p_refill_per_sec);
  IF v_tokens >= p_cost THEN
    UPDATE rate_limit_buckets SET tokens = v_tokens - p_cost, capacity = p_capacity, refill_per_sec = p_refill_per_sec,
      updated_at = greatest(v_now, b.updated_at) WHERE bucket_key = p_key;
    RETURN QUERY SELECT true, 0;
  ELSE
    UPDATE rate_limit_buckets SET tokens = v_tokens, capacity = p_capacity, refill_per_sec = p_refill_per_sec,
      updated_at = greatest(v_now, b.updated_at) WHERE bucket_key = p_key;
    RETURN QUERY SELECT false, greatest(1, ceil((p_cost - v_tokens) / p_refill_per_sec))::int;
  END IF;
END $$;

-- Idempotency keys of the lender API (§8.8), scoped to the calling API client. EXECUTE: app_lender.
CREATE FUNCTION idem_lookup(p_idem_key text, p_method text, p_path text, p_request_hash bytea)
RETURNS TABLE (hit boolean, hash_match boolean, status_code int, response_body_enc bytea)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE k idempotency_keys%ROWTYPE;
BEGIN
  IF app_claim('actor_type') IS DISTINCT FROM 'api_client' OR app_uuid('actor_id') IS NULL THEN
    RAISE EXCEPTION 'idem: API clients only' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO k FROM idempotency_keys WHERE api_client_id = app_uuid('actor_id') AND idem_key = p_idem_key AND expires_at > app_now();
  IF NOT FOUND THEN RETURN QUERY SELECT false, false, NULL::int, NULL::bytea; RETURN; END IF;
  RETURN QUERY SELECT true, (k.request_hash = p_request_hash AND k.method = p_method AND k.path = p_path), k.status_code, k.response_body_enc;
END $$;

CREATE FUNCTION idem_store(p_idem_key text, p_method text, p_path text, p_request_hash bytea, p_status_code int, p_response_body_enc bytea)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF app_claim('actor_type') IS DISTINCT FROM 'api_client' OR app_uuid('actor_id') IS NULL THEN
    RAISE EXCEPTION 'idem: API clients only' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO idempotency_keys (api_client_id, idem_key, method, path, request_hash, status_code, response_body_enc, created_at, expires_at)
  VALUES (app_uuid('actor_id'), p_idem_key, p_method, p_path, p_request_hash, p_status_code, p_response_body_enc, app_now(), app_now() + interval '24 hours')
  ON CONFLICT (api_client_id, idem_key) DO UPDATE SET method = EXCLUDED.method, path = EXCLUDED.path, request_hash = EXCLUDED.request_hash,
    status_code = EXCLUDED.status_code, response_body_enc = EXCLUDED.response_body_enc, created_at = EXCLUDED.created_at,
    expires_at = EXCLUDED.expires_at
    WHERE idempotency_keys.expires_at <= app_now();
  RETURN FOUND;
END $$;

-- Human-facing yearly sequences (§4.1): 'RC' tracking numbers, 'PA' application refs. EXECUTE: app_borrower,
-- app_lender, app_staff, app_public, app_system.
CREATE FUNCTION next_yearly_ref(p_kind text, p_year int) RETURNS bigint
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  INSERT INTO yearly_refs (kind, year, last_value) VALUES (p_kind, p_year, 1)
  ON CONFLICT (kind, year) DO UPDATE SET last_value = yearly_refs.last_value + 1
  RETURNING last_value
$$;

-- ── lender access ─────────────────────────────────────────────────────────────────────────────────────────────────
-- Share-code lookup at /p/buscar (§9.3): the borrower and, if one exists, the application of an effective consent to
-- this lender - to the server only. Unknown, expired, revoked and locked codes all return nothing. EXECUTE: app_lender.
CREATE FUNCTION share_code_resolve(p_code_hmac bytea) RETURNS TABLE (borrower_id uuid, application_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE sc share_codes%ROWTYPE; v_app uuid;
BEGIN
  IF app_lender_id() IS NULL THEN RAISE EXCEPTION 'share code: lender claim required' USING ERRCODE = 'P0001'; END IF;
  SELECT s.* INTO sc FROM share_codes s JOIN borrowers b ON b.id = s.borrower_id
    WHERE s.purpose = 'lender_lookup' AND s.code_hmac = p_code_hmac AND s.status = 'active' AND s.expires_at > app_now()
      AND (s.locked_until IS NULL OR s.locked_until <= app_now()) AND b.status <> 'deleted'
    FOR UPDATE OF s;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE share_codes SET uses = uses + 1 WHERE id = sc.id;
  SELECT a.id INTO v_app FROM loan_applications a JOIN consent_state c ON c.consent_id = a.consent_id
    WHERE a.borrower_id = sc.borrower_id AND a.lender_id = app_lender_id() AND c.status = 'active' AND c.expires_at > app_now()
    ORDER BY a.opened_at DESC LIMIT 1;
  RETURN QUERY SELECT sc.borrower_id, v_app;
END $$;

-- Consent-bound and reporting tokens (§8.2). EXECUTE: app_lender (the gateway, actor = the API client).
CREATE FUNCTION token_issue(p jsonb) RETURNS TABLE (token_id uuid, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  s consent_state%ROWTYPE; v_scopes text[] := ARRAY(SELECT jsonb_array_elements_text(p->'scope_tokens'));
  v_ttl int := coalesce((p->>'ttl_s')::int, 300); v_exp timestamptz; v_id uuid := (p->>'id')::uuid;
BEGIN
  IF app_claim('actor_type') IS DISTINCT FROM 'api_client' OR app_uuid('actor_id') IS NULL OR app_lender_id() IS NULL THEN
    RAISE EXCEPTION 'token: API clients only' USING ERRCODE = 'P0001';
  END IF;
  IF v_ttl NOT BETWEEN 60 AND 600 OR cardinality(v_scopes) = 0 OR p->>'cnf_x5t_s256' IS NULL THEN
    RAISE EXCEPTION 'token: bad request' USING ERRCODE = 'P0001';
  END IF;
  v_exp := app_now() + make_interval(secs => v_ttl);
  IF p->>'token_type' = 'consent' THEN
    SELECT * INTO s FROM consent_state WHERE consent_id = (p->>'consent_id')::uuid AND lender_id = app_lender_id()
      AND status = 'active' AND consent_state.expires_at > app_now();
    IF NOT FOUND OR s.purpose_code IS DISTINCT FROM p->>'purpose_code' OR s.application_ref IS DISTINCT FROM p->>'application_ref'
       OR NOT (v_scopes <@ s.scope_tokens) OR s.purpose_code NOT IN ('loan_evaluation', 'rebuild_referral') THEN
      RAISE EXCEPTION 'token: consent not valid for this token' USING ERRCODE = 'P0001';
    END IF;
    v_exp := least(v_exp, s.expires_at);
  ELSIF p->>'token_type' = 'reporting' THEN
    IF p->>'consent_id' IS NOT NULL OR v_scopes IS DISTINCT FROM ARRAY['repayments:report'] OR p->>'purpose_code' IS DISTINCT FROM 'repayment_reporting' THEN
      RAISE EXCEPTION 'token: bad reporting token' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    RAISE EXCEPTION 'token: bad type' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO lender_access_tokens (id, token_hash, token_type, api_client_id, lender_id, consent_id, scope_tokens, purpose_code,
    application_ref, cnf_x5t_s256, issued_at, expires_at)
  VALUES (v_id, decode(p->>'token_hash', 'hex'), p->>'token_type', app_uuid('actor_id'), app_lender_id(), (p->>'consent_id')::uuid,
    v_scopes, p->>'purpose_code', p->>'application_ref', p->>'cnf_x5t_s256', app_now(), v_exp);
  RETURN QUERY SELECT v_id, v_exp;
END $$;

-- E1 lookup: the calling client's token plus the CURRENT consent state (never cached, §7.9). EXECUTE: app_lender.
CREATE FUNCTION token_lookup(p_token_hash bytea)
RETURNS TABLE (token_id uuid, token_type text, api_client_id uuid, lender_id uuid, consent_id uuid, scope_tokens text[],
  purpose_code text, application_ref text, cnf_x5t_s256 text, issued_at timestamptz, expires_at timestamptz, revoked_at timestamptz,
  borrower_id uuid, consent_status text, consent_expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.token_type, t.api_client_id, t.lender_id, t.consent_id, t.scope_tokens, t.purpose_code, t.application_ref,
         t.cnf_x5t_s256, t.issued_at, t.expires_at, t.revoked_at, s.borrower_id, s.status, s.expires_at
  FROM lender_access_tokens t LEFT JOIN consent_state s ON s.consent_id = t.consent_id
  WHERE t.token_hash = p_token_hash AND t.api_client_id = app_uuid('actor_id') AND t.lender_id = app_lender_id()
$$;

-- Assisted / remote requests (§7.16). The borrower claims by QR (request id + nonce HMAC) or by the 6-digit code
-- (code HMAC). Targeted requests can be claimed only by their target. 5 wrong QR nonces lock a request. Returns what
-- the consent screen shows; nothing for a wrong, expired, locked or foreign request. EXECUTE: app_borrower.
CREATE FUNCTION consent_request_claim(p_request_id uuid, p_secret_hmac bytea, p_via text, p_claimer_hint text)
RETURNS TABLE (request_id uuid, lender_id uuid, branch_id uuid, requested_by_user_id uuid, mode text, application_ref text,
  purpose_code text, requested_items jsonb, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE r consent_requests%ROWTYPE;
BEGIN
  IF app_claim('actor_type') IS DISTINCT FROM 'borrower' OR app_borrower_id() IS NULL THEN
    RAISE EXCEPTION 'request: borrowers only' USING ERRCODE = 'P0001';
  END IF;
  IF p_via = 'qr' THEN
    SELECT * INTO r FROM consent_requests WHERE id = p_request_id FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
    IF r.qr_nonce_hmac IS DISTINCT FROM p_secret_hmac THEN
      UPDATE consent_requests SET code_attempts = code_attempts + 1 WHERE id = r.id;
      RETURN;
    END IF;
  ELSIF p_via = 'code' THEN
    SELECT * INTO r FROM consent_requests WHERE request_code_hmac = p_secret_hmac AND status IN ('pending', 'claimed')
      AND consent_requests.expires_at > app_now() ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN RETURN; END IF;
  ELSE
    RAISE EXCEPTION 'request: bad claim method' USING ERRCODE = 'P0001';
  END IF;
  IF r.code_attempts >= 5 OR r.expires_at <= app_now() THEN RETURN; END IF;
  IF r.target_borrower_id IS NOT NULL AND r.target_borrower_id <> app_borrower_id() THEN RETURN; END IF;
  IF r.status = 'pending' THEN
    UPDATE consent_requests SET status = 'claimed', claimed_by_borrower_id = app_borrower_id(), claimed_device_id = app_uuid('device_id'),
      claimed_at = app_now(), claimer_hint = left(p_claimer_hint, 40) WHERE id = r.id;
  ELSIF NOT (r.status = 'claimed' AND r.claimed_by_borrower_id = app_borrower_id()) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT r.id, r.lender_id, r.branch_id, r.requested_by_user_id, r.mode, r.application_ref, r.purpose_code,
    r.requested_items, r.expires_at;
END $$;

-- "No quiero compartir" (§7.16): the borrower who claimed the request declines it. EXECUTE: app_borrower.
CREATE FUNCTION consent_request_decline(p_request_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE consent_requests SET status = 'declined', resolved_at = app_now()
    WHERE id = p_request_id AND status = 'claimed' AND claimed_by_borrower_id = app_borrower_id();
  RETURN FOUND;
END $$;

-- Targets a pending request of this lender at a live borrower ({phone_bidx} | {share_code_hmac} | {borrower_id});
-- returns nothing either way, so the officer never learns whether a phone has an account. EXECUTE: app_lender.
CREATE FUNCTION consent_request_target(p_request_id uuid, p_target jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_borrower uuid;
BEGIN
  IF app_lender_id() IS NULL THEN RAISE EXCEPTION 'request: lender claim required' USING ERRCODE = 'P0001'; END IF;
  IF p_target ? 'phone_bidx' THEN
    SELECT id INTO v_borrower FROM borrowers WHERE phone_bidx = decode(p_target->>'phone_bidx', 'hex') AND status <> 'deleted';
  ELSIF p_target ? 'share_code_hmac' THEN
    SELECT s.borrower_id INTO v_borrower FROM share_codes s JOIN borrowers b ON b.id = s.borrower_id
      WHERE s.purpose = 'lender_lookup' AND s.code_hmac = decode(p_target->>'share_code_hmac', 'hex') AND s.status = 'active'
        AND s.expires_at > app_now() AND b.status <> 'deleted';
  ELSIF p_target ? 'borrower_id' THEN
    SELECT id INTO v_borrower FROM borrowers WHERE id = (p_target->>'borrower_id')::uuid AND status <> 'deleted';
  END IF;
  IF v_borrower IS NOT NULL THEN
    UPDATE consent_requests SET target_borrower_id = v_borrower
      WHERE id = p_request_id AND lender_id = app_lender_id() AND status = 'pending' AND target_borrower_id IS NULL;
  END IF;
END $$;

-- ── staff ────────────────────────────────────────────────────────────────────────────────────────────────────────────
-- Support code (§15.3): requires support_agent; marks the code used and opens an 8 h case for that borrower only.
-- An unknown, used or expired code returns NULL. EXECUTE: app_staff.
CREATE FUNCTION support_code_redeem(p_code_hmac bytea) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_borrower uuid; v_case uuid;
BEGIN
  IF NOT ('support_agent' = ANY (string_to_array(coalesce(app_claim('staff_roles'), ''), ','))) OR app_staff_id() IS NULL THEN
    RAISE EXCEPTION 'support: support agents only' USING ERRCODE = 'P0001';
  END IF;
  UPDATE support_codes SET used_at = app_now() WHERE code_hmac = p_code_hmac AND used_at IS NULL AND expires_at > app_now()
    RETURNING borrower_id INTO v_borrower;
  IF v_borrower IS NULL THEN RETURN NULL; END IF;
  INSERT INTO support_cases (id, borrower_id, staff_id, opened_via, status, opened_at, expires_at)
    VALUES (uuidv7(), v_borrower, app_staff_id(), 'support_code', 'open', app_now(), app_now() + interval '8 hours')
    RETURNING id INTO v_case;
  RETURN v_case;
END $$;

-- In-person recovery attestation (§6.1): a loan officer (app_lender) or field agent (app_staff) types the CI number
-- (blind index) and the borrower's recovery code. Returns whether the CI matched. EXECUTE: app_lender, app_staff.
CREATE FUNCTION recovery_attest(p_request_code_hmac bytea, p_ci_bidx bytea, p_org_id uuid DEFAULT NULL) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_role text := current_setting('role', true); v_user uuid; v_org uuid; rc recovery_cases%ROWTYPE; v_match boolean;
BEGIN
  IF v_role = 'app_lender' AND app_claim('actor_type') = 'lender_user' THEN
    v_user := app_uuid('actor_id'); v_org := app_lender_id();
  ELSIF v_role = 'app_staff' AND 'field_agent' = ANY (string_to_array(coalesce(app_claim('staff_roles'), ''), ',')) THEN
    v_user := app_staff_id(); v_org := p_org_id;
  ELSE
    RAISE EXCEPTION 'recovery: officers and field agents only' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO rc FROM recovery_cases WHERE request_code_hmac = p_request_code_hmac AND status = 'started'
    AND expires_at > app_now() AND method IN ('in_person_branch', 'in_person_gremio') FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  v_match := EXISTS (SELECT 1 FROM borrower_identity i WHERE i.borrower_id = rc.borrower_id AND i.ci_bidx = p_ci_bidx);
  IF v_match THEN
    UPDATE recovery_cases SET status = 'attested', attested_by_user_id = v_user, attested_org_id = v_org, attested_at = app_now(),
      ci_bidx_match = true WHERE id = rc.id;
  ELSE
    UPDATE recovery_cases SET ci_bidx_match = false WHERE id = rc.id;
  END IF;
  RETURN v_match;
END $$;

-- ── public ───────────────────────────────────────────────────────────────────────────────────────────────────────────
-- /verificar (§13.6): one entry point for app_public. Unknown id and bad code both answer 'not_verified' (an unknown id
-- writes no row); 10 bad codes in 1 h lock the code for 1 h (trigger share_code_attempt). Details are returned to the
-- server only, and only meaningful for 'authentic'.
CREATE FUNCTION public_verify_certificate(p_public_id text, p_code_hmac bytea, p_file_sha256 bytea, p_channel text,
  p_ip_hmac bytea, p_ua_family text)
RETURNS TABLE (result text, certificate_id uuid, borrower_id uuid, issued_at timestamptz, expires_at timestamptz,
  public_summary jsonb, snapshot_hash bytea, certified boolean, file_match boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c certificates%ROWTYPE; sc share_codes%ROWTYPE; v_stored text; v_match boolean := NULL; v_ok boolean;
BEGIN
  IF p_channel NOT IN ('web', 'json') THEN RAISE EXCEPTION 'verify: bad channel' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO c FROM certificates WHERE public_id = p_public_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_verified'::text, NULL::uuid, NULL::uuid, NULL::timestamptz, NULL::timestamptz, NULL::jsonb, NULL::bytea, NULL::boolean, NULL::boolean;
    RETURN;
  END IF;
  SELECT * INTO sc FROM share_codes s WHERE s.certificate_id = c.id AND s.purpose = 'certificate_verify' AND s.status = 'active'
    ORDER BY s.created_at DESC LIMIT 1 FOR UPDATE;
  IF sc.id IS NOT NULL AND sc.locked_until > app_now() THEN
    v_stored := 'locked';
  ELSE
    -- an active certificate accepts only its active code; an ended one accepts any code it ever had (proof of possession)
    v_ok := (sc.id IS NOT NULL AND sc.code_hmac = p_code_hmac)
      OR (c.status <> 'active' AND EXISTS (SELECT 1 FROM share_codes s WHERE s.certificate_id = c.id AND s.purpose = 'certificate_verify'
                                           AND s.code_hmac = p_code_hmac));
    IF NOT coalesce(v_ok, false) THEN
      v_stored := 'bad_code';
    ELSE
      v_stored := CASE WHEN c.status IN ('revoked', 'shredded') THEN 'revoked' WHEN c.status = 'superseded' THEN 'superseded'
        WHEN c.status = 'expired' OR c.expires_at <= app_now() THEN 'expired' ELSE 'authentic' END;
      IF sc.id IS NOT NULL THEN UPDATE share_codes SET uses = uses + 1 WHERE id = sc.id; END IF;
      IF p_file_sha256 IS NOT NULL THEN v_match := (p_file_sha256 = c.pdf_sha256); END IF;
    END IF;
  END IF;
  INSERT INTO certificate_verifications (id, certificate_id, at, result, channel, file_hash_checked, file_hash_match, ip_hmac, ua_family)
    VALUES (uuidv7(), c.id, app_now(), v_stored, p_channel, p_file_sha256 IS NOT NULL AND v_match IS NOT NULL, v_match, p_ip_hmac, p_ua_family);
  RETURN QUERY SELECT CASE v_stored WHEN 'bad_code' THEN 'not_verified' ELSE v_stored END, c.id, c.borrower_id,
    c.issued_at, c.expires_at, c.public_summary, c.snapshot_hash, c.certified, v_match;
END $$;

-- Public complaint form (§10.13.2): inserts the complaint and its 'created' event. EXECUTE: app_public.
CREATE FUNCTION complaint_public_create(p jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid := (p->>'id')::uuid;
BEGIN
  INSERT INTO complaints (id, tracking_no, check_code_hmac, borrower_id, channel, category, description_enc, contact_phone_enc,
    status, priority, received_at, ack_due_at, response_due_at)
  VALUES (v_id, p->>'tracking_no', decode(p->>'check_code_hmac', 'hex'), NULL, 'web_public', p->>'category',
    decode(p->>'description_enc', 'hex'), decode(p->>'contact_phone_enc', 'hex'), 'received', coalesce((p->>'priority')::smallint, 3),
    app_now(), (p->>'ack_due_at')::timestamptz, (p->>'response_due_at')::timestamptz);
  INSERT INTO complaint_events (id, complaint_id, at, kind, visible_to_borrower, actor_type) VALUES (uuidv7(), v_id, app_now(), 'created', true, 'public');
  RETURN v_id;
END $$;

-- Public tracking with the tracking number and check code: status, dates and the visible events (text as
-- ENC(s:support) hex, decrypted by the server). Nothing for a wrong pair. EXECUTE: app_public.
CREATE FUNCTION complaint_public_track(p_tracking_no text, p_check_code_hmac bytea)
RETURNS TABLE (status text, received_at timestamptz, ack_due_at timestamptz, response_due_at timestamptz, extended_until timestamptz,
  responded_at timestamptz, closed_at timestamptz, events jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.status, c.received_at, c.ack_due_at, c.response_due_at, c.extended_until, c.responded_at, c.closed_at,
         coalesce((SELECT jsonb_agg(jsonb_build_object('id', e.id, 'kind', e.kind, 'at', iso_ms(e.at), 'text_enc', encode(e.text_enc, 'hex')) ORDER BY e.at, e.id)
                   FROM complaint_events e WHERE e.complaint_id = c.id AND e.visible_to_borrower), '[]'::jsonb)
  FROM complaints c WHERE c.tracking_no = p_tracking_no AND c.check_code_hmac = p_check_code_hmac
$$;

-- Logged-in confirmation (§10.13.2): {complaint_id} confirms an own pending complaint; {whatsapp_inbound_id, complaint:{…}}
-- turns the caller's own WhatsApp ticket (phone match) into a complaint. Returns the complaint id or NULL. EXECUTE: app_borrower.
CREATE FUNCTION complaint_confirm(p jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid; w whatsapp_inbound%ROWTYPE; c jsonb := p->'complaint';
BEGIN
  IF app_claim('actor_type') IS DISTINCT FROM 'borrower' OR app_borrower_id() IS NULL THEN
    RAISE EXCEPTION 'complaint: borrowers only' USING ERRCODE = 'P0001';
  END IF;
  IF p ? 'complaint_id' THEN
    UPDATE complaints SET status = 'received' WHERE id = (p->>'complaint_id')::uuid AND borrower_id = app_borrower_id()
      AND status = 'pending_confirmation' RETURNING id INTO v_id;
    IF v_id IS NULL THEN RETURN NULL; END IF;
    INSERT INTO complaint_events (id, complaint_id, at, kind, visible_to_borrower, actor_type, actor_id)
      VALUES (uuidv7(), v_id, app_now(), 'confirmed', true, 'borrower', app_borrower_id());
    RETURN v_id;
  END IF;
  SELECT w0.* INTO w FROM whatsapp_inbound w0 JOIN borrowers b ON b.id = app_borrower_id() AND b.phone_bidx = w0.from_phone_bidx
    WHERE w0.id = (p->>'whatsapp_inbound_id')::uuid AND w0.ticket_status = 'pending_login' AND w0.expires_at > app_now() FOR UPDATE OF w0;
  IF NOT FOUND OR c IS NULL THEN RETURN NULL; END IF;
  v_id := (c->>'id')::uuid;
  INSERT INTO complaints (id, tracking_no, check_code_hmac, borrower_id, channel, category, description_enc, status, priority,
    received_at, ack_due_at, response_due_at)
  VALUES (v_id, c->>'tracking_no', decode(c->>'check_code_hmac', 'hex'), app_borrower_id(), 'whatsapp', c->>'category',
    decode(c->>'description_enc', 'hex'), 'received', coalesce((c->>'priority')::smallint, 3), app_now(),
    (c->>'ack_due_at')::timestamptz, (c->>'response_due_at')::timestamptz);
  INSERT INTO complaint_events (id, complaint_id, at, kind, visible_to_borrower, actor_type, actor_id) VALUES
    (uuidv7(), v_id, app_now(), 'created', true, 'borrower', app_borrower_id()),
    (uuidv7(), v_id, app_now(), 'confirmed', true, 'borrower', app_borrower_id());
  UPDATE whatsapp_inbound SET ticket_status = 'confirmed', complaint_id = v_id WHERE id = w.id;
  RETURN v_id;
END $$;

-- ── gremio promoter tickets (§12.8) ──────────────────────────────────────────────────────────────────────────────────
-- Links a fresh ticket ('/crear?ficha=<gremio>-<ticket_no>') to the signed-up borrower. EXECUTE: app_borrower.
CREATE FUNCTION ticket_link(p_gremio_code text, p_ticket_no text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  IF app_borrower_id() IS NULL THEN RAISE EXCEPTION 'ticket: borrower claim required' USING ERRCODE = 'P0001'; END IF;
  UPDATE promoter_tickets t SET borrower_id = app_borrower_id(), status_cached = 'started', linked_at = app_now()
    FROM gremios g
    WHERE g.id = t.gremio_id AND g.code = p_gremio_code AND t.ticket_no = p_ticket_no AND t.borrower_id IS NULL
      AND t.status_cached = 'issued' AND t.created_at > app_now() - interval '30 days'
    RETURNING t.id INTO v_id;
  RETURN v_id;
END $$;

-- The promoter's own tickets: ticket number, status and La Paz date only - never a name, phone, CI or borrower id.
-- EXECUTE: app_public with the promoter_user_id claim.
CREATE FUNCTION promoter_ticket_list(p_promoter_user_id uuid) RETURNS TABLE (ticket_no text, status text, created_on date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF p_promoter_user_id IS NULL OR p_promoter_user_id IS DISTINCT FROM app_uuid('promoter_user_id') THEN
    RAISE EXCEPTION 'tickets: promoter claim mismatch' USING ERRCODE = 'P0001';
  END IF;
  RETURN QUERY SELECT t.ticket_no, t.status_cached, (t.created_at AT TIME ZONE 'America/La_Paz')::date
    FROM promoter_tickets t WHERE t.promoter_user_id = p_promoter_user_id ORDER BY t.created_at DESC, t.ticket_no DESC;
END $$;
