-- =====================================================================
--  Attendance needs a current subscription (rule of 2026-11-30), and the
--  Counter Portal checks it before every scan. Counter logins may now READ
--  their own school's subscriptions (status and dates) - nothing else of
--  billing, and never another school's.
-- =====================================================================
CREATE POLICY counter_read ON "subscriptions" FOR SELECT
  USING ("school_id" = (SELECT app_counter_school_id()));
