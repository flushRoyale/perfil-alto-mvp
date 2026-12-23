-- Control-plane views (§15.6, §15.11, G08). Both expose aggregates only, so they are owner views (no per-row RLS);
-- SELECT is granted to the roles that render them (the policy-matrix test checks these grants).

-- G08 auto-check: active org users without an unrevoked passkey must be 0 (passkeys are the only org login, §6.2).
CREATE VIEW mfa_coverage AS
  SELECT o.kind AS org_kind,
         count(*) FILTER (WHERE u.status = 'active') AS active_users,
         count(*) FILTER (WHERE u.status = 'active' AND NOT EXISTS (
           SELECT 1 FROM webauthn_credentials c WHERE c.org_user_id = u.id AND c.revoked_at IS NULL)) AS active_without_credential
  FROM org_users u JOIN orgs o ON o.id = u.org_id
  GROUP BY o.kind;

-- Quarterly access review status (A24: not completed 15 days after the quarter starts).
CREATE VIEW access_review_status AS
  SELECT r.id AS review_id, r.quarter, r.status, r.started_at, r.completed_at,
         make_date(substr(r.quarter, 1, 4)::int, (substr(r.quarter, 7, 1)::int - 1) * 3 + 1, 1) + 15 AS due_on,
         count(i.id) AS items_total,
         count(i.decided_at) AS items_decided,
         (r.completed_by IS NOT NULL AND r.cosigned_by IS NOT NULL) AS cosigned
  FROM access_reviews r LEFT JOIN access_review_items i ON i.review_id = r.id
  GROUP BY r.id;

GRANT SELECT ON mfa_coverage, access_review_status TO ctl_org, ctl_system;
