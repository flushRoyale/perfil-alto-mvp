-- Control plane roles (§4.2). NOLOGIN group roles; every transaction runs SET LOCAL ROLE <role> (withRole).
-- Production logs in as app_login, which is granted these roles; PGlite uses the bootstrap superuser.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['ctl_public', 'ctl_org', 'ctl_gateway', 'ctl_system'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS', r);
    END IF;
  END LOOP;
END $$;

-- No ambient privileges: functions created from now on are not executable by PUBLIC, and only the owner creates
-- objects. Table grants and RLS policies are generated from src/platform/db/policyMatrix.ts (0004_grants).
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO ctl_public, ctl_org, ctl_gateway, ctl_system;
