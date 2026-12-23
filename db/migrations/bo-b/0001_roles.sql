-- BO-B data-plane roles (§4.2). NOLOGIN group roles; every transaction runs SET LOCAL ROLE <role> (withRole).
-- Production logs in as app_login, which is granted these roles; PGlite uses the bootstrap superuser.
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['app_auth', 'app_borrower', 'app_lender', 'app_staff', 'app_public', 'app_system'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS', r);
    END IF;
  END LOOP;
END $$;

-- No ambient privileges: functions created from now on are not executable by PUBLIC, and only the owner creates
-- objects. Grants and policies are generated from src/platform/db/policyMatrix.ts (0028_grants, 0029_policies).
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO app_auth, app_borrower, app_lender, app_staff, app_public, app_system;
