-- Schema checks (§4.1, §4.6): fail the migration if any table lacks ENABLE + FORCE row level security, if any column
-- lacks valid inventory tags, or if PUBLIC holds any privilege on a table or view. (Module escape-hatch tables run
-- after this file and are held to the same rules by the migration lint.)
DO $$
DECLARE r record; v_bad text[] := '{}';
BEGIN
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT (c.relrowsecurity AND c.relforcerowsecurity) LOOP
    v_bad := v_bad || ('no forced RLS: ' || r.relname);
  END LOOP;
  FOR r IN SELECT c.relname, a.attname, col_description(c.oid, a.attnum) AS d
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped LOOP
    IF r.d IS NULL OR r.d !~ '^purpose=[^;]+;retention=[^;]+;class=(pii|financial|biometric|auth|ops|ref);enc=(b|s|none);lender_scope=(identity|income|obligations|essentials|business|ceiling|certificate|none)$' THEN
      v_bad := v_bad || ('inventory tags: ' || r.relname || '.' || r.attname);
    END IF;
  END LOOP;
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v')
             AND EXISTS (SELECT 1 FROM aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x WHERE x.grantee = 0) LOOP
    v_bad := v_bad || ('PUBLIC privilege: ' || r.relname);
  END LOOP;
  IF cardinality(v_bad) > 0 THEN
    RAISE EXCEPTION 'schema checks failed: %', array_to_string(v_bad, '; ');
  END IF;
END $$;
