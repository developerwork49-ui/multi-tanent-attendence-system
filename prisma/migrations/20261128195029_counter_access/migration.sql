-- =====================================================================
--  Counter Portal: COUNTER logins and their database permissions.
--
--  A counter operator belongs to one school. It may READ that school's
--  students, classes, photos and settings, and MANAGE that school's
--  attendance - nothing else. It can never create or change students.
--  The app declares it with app.role = 'counter' + app.school_id.
--
--  School Admins may add and update COUNTER logins of their own school
--  (and only COUNTER logins - never admins).
-- =====================================================================

-- Counters and School Admins belong to a school; Super Admins don't.
ALTER TABLE "users" DROP CONSTRAINT "users_role_school_check";
ALTER TABLE "users" ADD CONSTRAINT "users_role_school_check" CHECK (
  ("role" = 'SUPER_ADMIN' AND "school_id" IS NULL) OR
  ("role" IN ('SCHOOL_ADMIN', 'COUNTER') AND "school_id" IS NOT NULL)
);

-- The school of the current counter request (NULL for any other role).
CREATE FUNCTION app_counter_school_id() RETURNS integer
  LANGUAGE sql STABLE
  AS $$ SELECT CASE WHEN current_setting('app.role', true) = 'counter'
                    THEN nullif(current_setting('app.school_id', true), '')::integer
               END $$;

-- Read-only: own school's master data.
CREATE POLICY counter_read ON "schools"         FOR SELECT USING ("id"        = (SELECT app_counter_school_id()));
CREATE POLICY counter_read ON "class_groups"    FOR SELECT USING ("school_id" = (SELECT app_counter_school_id()));
CREATE POLICY counter_read ON "students"        FOR SELECT USING ("school_id" = (SELECT app_counter_school_id()));
CREATE POLICY counter_read ON "student_photos"  FOR SELECT USING ("school_id" = (SELECT app_counter_school_id()));
CREATE POLICY counter_read ON "school_settings" FOR SELECT USING ("school_id" = (SELECT app_counter_school_id()));

-- Attendance: full management of own school's attendance.
CREATE POLICY counter_all ON "attendance"
  USING ("school_id" = (SELECT app_counter_school_id()))
  WITH CHECK ("school_id" = (SELECT app_counter_school_id()));

-- Audit: may add entries for own school only (never read, change or delete).
CREATE POLICY counter_insert ON "audit_logs" FOR INSERT
  WITH CHECK ("school_id" = (SELECT app_counter_school_id()));

-- School Admins: manage COUNTER logins of their own school only.
CREATE POLICY school_counter_insert ON "users" FOR INSERT
  WITH CHECK ("school_id" = (SELECT app_current_school_id()) AND "role" = 'COUNTER');
CREATE POLICY school_counter_update ON "users" FOR UPDATE
  USING ("school_id" = (SELECT app_current_school_id()) AND "role" = 'COUNTER')
  WITH CHECK ("school_id" = (SELECT app_current_school_id()) AND "role" = 'COUNTER');
