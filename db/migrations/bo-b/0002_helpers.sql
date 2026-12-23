-- SQL helpers without table access (§4.2): claim accessors, the reviewer queue map and the encoders used by the
-- definer functions. STABLE/IMMUTABLE, search_path pinned. The helpers that read tables (access_logged,
-- lender_consent_covers, lender_consent_active, staff_can_access, reporting_authorized) live in 0016_access_fns,
-- after their tables exist. EXECUTE grants: 0028_grants (generated from policyMatrix.ts).
CREATE FUNCTION app_claim(name text) RETURNS text
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = public AS $$
  SELECT nullif(current_setting('app.' || name, true), '')
$$;

CREATE FUNCTION app_uuid(name text) RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = public AS $$
  SELECT app_claim(name)::uuid
$$;

-- The `now` claim is set by withRole outside pilot (fake clock in tests); pilot forbids it, so now() is used.
CREATE FUNCTION app_now() RETURNS timestamptz
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = public AS $$
  SELECT coalesce(app_claim('now')::timestamptz, now())
$$;

CREATE FUNCTION app_borrower_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = public AS $$ SELECT app_uuid('borrower_id') $$;

CREATE FUNCTION app_lender_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = public AS $$ SELECT app_uuid('lender_id') $$;

CREATE FUNCTION app_staff_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = public AS $$ SELECT app_uuid('staff_id') $$;

-- Review queue membership (§15.5): verification_reviewer → all six queues; nobody else.
CREATE FUNCTION review_queues_for(p_roles text) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = public AS $$
  SELECT CASE WHEN 'verification_reviewer' = ANY (string_to_array(coalesce(p_roles, ''), ','))
    THEN ARRAY['identity', 'document', 'fraud', 'duplicate', 'correction', 'recovery']
    ELSE '{}'::text[] END
$$;

-- base64url (no padding) -> bytea; NULL stays NULL; anything else raises.
CREATE FUNCTION b64url_decode(p text) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = public AS $$
BEGIN
  IF p IS NULL THEN RETURN NULL; END IF;
  IF p !~ '^[A-Za-z0-9_-]*$' THEN RAISE EXCEPTION 'b64url: bad input' USING ERRCODE = '22023'; END IF;
  RETURN decode(translate(p, '-_', '+/') || repeat('=', (4 - length(p) % 4) % 4), 'base64');
END $$;

-- RFC 3339 UTC with milliseconds, exactly as Date.prototype.toISOString() (§5.8).
CREATE FUNCTION iso_ms(p timestamptz) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = public AS $$
  SELECT to_char(p AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;

-- JCS (RFC 8785 subset of §5.8) of a jsonb value, byte-identical to src/platform/crypto/jcs.ts for the subset used by
-- ledger records: objects with ASCII keys (sorted), arrays, strings, safe integers, booleans and null. Used only for
-- the records the database itself writes (consent_end_children); everything else is canonicalized by the app.
CREATE FUNCTION jcs_text(p jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = public AS $$
DECLARE v_out text; v_k text; v_first boolean := true; v_e jsonb; v_s text; v_i int; v_c int;
BEGIN
  CASE jsonb_typeof(p)
    WHEN 'null' THEN RETURN 'null';
    WHEN 'boolean' THEN RETURN CASE WHEN p::text = 'true' THEN 'true' ELSE 'false' END;
    WHEN 'number' THEN
      v_s := p::text;
      IF v_s !~ '^-?(0|[1-9][0-9]{0,15})$' OR abs(v_s::numeric) > 9007199254740991 THEN
        RAISE EXCEPTION 'jcs: non-canonical number %', v_s USING ERRCODE = '22023';
      END IF;
      RETURN CASE WHEN v_s = '-0' THEN '0' ELSE v_s END;
    WHEN 'string' THEN
      v_s := p #>> '{}';
      v_out := '"';
      FOR v_i IN 1 .. length(v_s) LOOP
        v_c := ascii(substr(v_s, v_i, 1));
        v_out := v_out || CASE
          WHEN v_c = 34 THEN '\"' WHEN v_c = 92 THEN '\\'
          WHEN v_c = 8 THEN '\b' WHEN v_c = 9 THEN '\t' WHEN v_c = 10 THEN '\n' WHEN v_c = 12 THEN '\f' WHEN v_c = 13 THEN '\r'
          WHEN v_c < 32 THEN '\u' || lpad(to_hex(v_c), 4, '0')
          ELSE substr(v_s, v_i, 1) END;
      END LOOP;
      RETURN v_out || '"';
    WHEN 'array' THEN
      v_out := '[';
      FOR v_e IN SELECT value FROM jsonb_array_elements(p) WITH ORDINALITY ORDER BY ordinality LOOP
        v_out := v_out || CASE WHEN v_first THEN '' ELSE ',' END || jcs_text(v_e);
        v_first := false;
      END LOOP;
      RETURN v_out || ']';
    ELSE
      v_out := '{';
      FOR v_k IN SELECT k FROM jsonb_object_keys(p) k ORDER BY k COLLATE "C" LOOP
        IF v_k !~ '^[ -~]*$' THEN RAISE EXCEPTION 'jcs: non-ASCII key' USING ERRCODE = '22023'; END IF;
        v_out := v_out || CASE WHEN v_first THEN '' ELSE ',' END || jcs_text(to_jsonb(v_k)) || ':' || jcs_text(p -> v_k);
        v_first := false;
      END LOOP;
      RETURN v_out || '}';
  END CASE;
END $$;
