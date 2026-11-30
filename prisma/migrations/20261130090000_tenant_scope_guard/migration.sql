-- =====================================================================
--  SECURITY FIX (2026-11-30): schools could see other schools' data.
--
--  Cause: on Neon the app connects as the database owner role
--  (neondb_owner), which has the BYPASSRLS attribute. PostgreSQL skips
--  Row-Level Security completely for such a role - FORCE ROW LEVEL
--  SECURITY does not help - so every query saw every school's rows.
--
--  Fix: every app transaction now starts with app_enter_scope(). It
--    1. declares who is asking (app.role, app.school_id, ...), as before;
--    2. switches to the limited role "attendance_runtime" for the rest of
--       the transaction when that role exists. That role cannot bypass
--       Row-Level Security, owns nothing and may only read/write rows;
--    3. refuses to continue (error) if the connection could still bypass
--       Row-Level Security - the app fails closed instead of leaking.
-- =====================================================================

-- Let the role running migrations (the app's login on Neon) switch to
-- attendance_runtime. PostgreSQL 16+ needs the explicit SET option.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'attendance_runtime') THEN
    RAISE NOTICE 'Role attendance_runtime does not exist here: no role switch (fine for local development).';
    RETURN;
  END IF;
  IF current_setting('server_version_num')::int >= 160000 THEN
    EXECUTE format('GRANT attendance_runtime TO %I WITH INHERIT FALSE, SET TRUE', current_user);
  ELSE
    EXECUTE format('GRANT attendance_runtime TO %I', current_user);
  END IF;
END
$$;

CREATE FUNCTION app_enter_scope(p_role text, p_school_id text, p_request_token_hash text, p_card_cnic text, p_card_dob text)
  RETURNS void
  LANGUAGE plpgsql VOLATILE
  AS $$
BEGIN
  -- Transaction-local: gone at COMMIT/ROLLBACK, never leaks to the next request.
  PERFORM set_config('app.role', p_role, true),
          set_config('app.school_id', p_school_id, true),
          set_config('app.request_token_hash', p_request_token_hash, true),
          set_config('app.card_cnic', p_card_cnic, true),
          set_config('app.card_dob', p_card_dob, true);

  IF current_user <> 'attendance_runtime' AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'attendance_runtime') THEN
    SET LOCAL ROLE attendance_runtime;
  END IF;

  IF (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'Refusing to run: database role % bypasses Row-Level Security (tenant isolation). Create the attendance_runtime role (see docs/deployment.md).', current_user
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END
$$;
