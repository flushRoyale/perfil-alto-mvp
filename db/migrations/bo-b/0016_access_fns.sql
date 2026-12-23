-- Access helpers used by the RLS policies (§4.2, §4.6, E4). SECURITY DEFINER (owner), STABLE, search_path pinned;
-- EXECUTE only where 0028_grants lists them. They live here, after their tables exist (the claim helpers without
-- table access are in 0002_helpers).

-- The access event of THIS transaction names THIS borrower (recordDataAccess sets the access_event_id claim, §18.2).
CREATE FUNCTION access_logged(p_borrower uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM audit_events WHERE event_id = app_uuid('access_event_id') AND txid = txid_current()
                 AND subject_borrower_id = p_borrower)
$$;

-- E4: the consent named by the consent_id claim is this lender's, outbound, active, unexpired and covers type:tier
-- (the tier argument is the row's own tier, so income:verified never exposes self_reported rows).
CREATE FUNCTION lender_consent_covers(p_borrower uuid, p_type text, p_tier text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM consent_state s
                 WHERE s.consent_id = app_uuid('consent_id') AND s.borrower_id = p_borrower AND s.lender_id = app_lender_id()
                   AND s.direction = 'outbound' AND s.status = 'active' AND s.expires_at > app_now()
                   AND (p_type || ':' || p_tier) = ANY (s.scope_tokens))
$$;

-- lend*: an effective outbound consent of this lender for the borrower (decryption of the borrower DEK, decisions).
CREATE FUNCTION lender_consent_active(p_borrower uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM consent_state s
                 WHERE s.consent_id = app_uuid('consent_id') AND s.borrower_id = p_borrower AND s.lender_id = app_lender_id()
                   AND s.direction = 'outbound' AND s.status = 'active' AND s.expires_at > app_now())
$$;

-- stf (§4.2): (a) an item of this reviewer's, assigned or awaiting the second decision; (b) an open, unexpired support
-- case of this agent; (c) an active emergency grant of this staff member naming the borrower.
CREATE FUNCTION staff_can_access(p_borrower uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM review_items r
                 WHERE r.id = app_uuid('review_item_id') AND r.assigned_to = app_staff_id() AND r.borrower_id = p_borrower
                   AND r.status IN ('assigned', 'awaiting_second'))
      OR EXISTS (SELECT 1 FROM support_cases c
                 WHERE c.id = app_uuid('support_case_id') AND c.staff_id = app_staff_id() AND c.borrower_id = p_borrower
                   AND c.status = 'open' AND c.expires_at > app_now())
      OR EXISTS (SELECT 1 FROM emergency_access_mirror m
                 WHERE m.grant_id = app_uuid('emergency_grant_id') AND m.staff_id = app_staff_id() AND p_borrower = ANY (m.borrower_ids)
                   AND app_now() >= m.activated_at AND app_now() < m.expires_at)
$$;

-- §8.14 conditions 1-2 for the caller's lender: the loan is this lender's and its repayment_reporting consent is
-- effective (active and unexpired).
CREATE FUNCTION reporting_authorized(p_loan uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM loans l JOIN consent_state s ON s.consent_id = l.reporting_consent_id
                 WHERE l.id = p_loan AND l.lender_id = app_lender_id() AND s.lender_id = app_lender_id()
                   AND s.borrower_id = l.borrower_id AND s.purpose_code = 'repayment_reporting'
                   AND s.status = 'active' AND s.expires_at > app_now())
$$;
