-- =====================================================================
--  Public website: a visitor holding a request's private status link may
--  also see the plan(s) of THAT request, even if the plan was retired
--  later (so the status page can always show what was requested and what
--  was approved). Everyone else still sees active plans only.
--
--  The lookup lives in a PL/pgSQL function on purpose: the request
--  policies already read "plans", so a plans policy that read
--  "subscription_requests" directly would be rejected by PostgreSQL as
--  infinite recursion. A PL/pgSQL function is never inlined, so its query
--  runs separately (still under the caller's Row-Level Security: it can
--  only see the request whose token hash was presented).
-- =====================================================================
CREATE FUNCTION app_request_plan_ids() RETURNS SETOF integer
  LANGUAGE plpgsql STABLE
  AS $$
BEGIN
  IF app_request_token_hash() IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT p FROM (
      SELECT r."requested_plan_id" AS p FROM "subscription_requests" r WHERE r."status_token_hash" = app_request_token_hash()
      UNION
      SELECT r."approved_plan_id" FROM "subscription_requests" r WHERE r."status_token_hash" = app_request_token_hash()
    ) ids
    WHERE p IS NOT NULL;
END $$;

DROP POLICY public_read ON "plans";

CREATE POLICY public_read ON "plans" FOR SELECT
  USING (
    (SELECT app_current_role()) = 'public'
    AND ("is_active" OR "id" IN (SELECT app_request_plan_ids()))
  );
