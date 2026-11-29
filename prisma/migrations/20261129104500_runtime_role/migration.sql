-- =====================================================================
--  Phase 24: a limited database role for the RUNNING app.
--
--  The app used to connect as the owner of the tables, and an owner can
--  switch Row-Level Security off (ALTER TABLE ... NO FORCE ROW LEVEL
--  SECURITY). "attendance_runtime" may only read and change rows - it
--  owns nothing, cannot change tables, and Row-Level Security always
--  applies to it.
--
--  It is a group role (NOLOGIN). Production connects with a login role
--  that is a member of it (see docs/deployment.md); migrations keep using
--  the owner role.
--
--  Creating roles needs the CREATEROLE right. Where the migration runner
--  doesn't have it (e.g. local development) this step is skipped with a
--  notice and nothing else changes.
-- =====================================================================
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'attendance_runtime') THEN
    IF NOT (SELECT rolcreaterole OR rolsuper FROM pg_roles WHERE rolname = current_user) THEN
      RAISE NOTICE 'Role attendance_runtime not created: % may not create roles (fine for local development).', current_user;
      RETURN;
    END IF;
    CREATE ROLE attendance_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;

  EXECUTE 'GRANT USAGE ON SCHEMA public TO attendance_runtime';
  EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO attendance_runtime';
  EXECUTE 'GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO attendance_runtime';
  -- The migration history is not the app's business.
  EXECUTE 'REVOKE ALL ON TABLE _prisma_migrations FROM attendance_runtime';
  -- Tables and sequences created by later migrations (run by this owner) get the same rights.
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO attendance_runtime';
  EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO attendance_runtime';
END
$$;
