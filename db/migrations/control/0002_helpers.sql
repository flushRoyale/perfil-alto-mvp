-- Claim helpers (§4.2). STABLE, no table access, search_path pinned. EXECUTE: every control role (granted here
-- because 0004_grants only covers tables; the policy-matrix test checks function privileges in both directions).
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

-- role(x) of §4.6 (control): x is one of the comma-separated roles of the org user.
CREATE FUNCTION app_has_role(p_role text) RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = public AS $$
  SELECT coalesce(p_role = ANY (string_to_array(app_claim('roles'), ',')), false)
$$;

-- Any platform role (org_kind = 'platform').
CREATE FUNCTION app_is_platform() RETURNS boolean
LANGUAGE sql STABLE PARALLEL SAFE SET search_path = public AS $$
  SELECT coalesce(app_claim('org_kind') = 'platform', false)
$$;

GRANT EXECUTE ON FUNCTION app_claim(text), app_uuid(text), app_now(), app_has_role(text), app_is_platform()
  TO ctl_public, ctl_org, ctl_gateway, ctl_system;
