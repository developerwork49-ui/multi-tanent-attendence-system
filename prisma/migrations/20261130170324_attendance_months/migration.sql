-- =====================================================================
--  Attendance stored by MONTH instead of by DAY.
--
--  Before: one row per student per day  (~365,000 rows a year per 1,000 students)
--  After:  one row per student per month (~12,000 rows a year per 1,000 students)
--
--    attendance_months (student_id, month 'YYYY-MM', school_id,
--                       days_data jsonb, days_meta jsonb)
--      days_data  {"1": "P", "2": "A", ...}       day -> P / A
--      days_meta  {"1": [1764567600, "qr"], ...}  day -> [marked at (Unix
--                 seconds), "qr" | "manual" | "auto", marked by user id?]
--
--  Every existing mark is copied (status, how, when and by whom), the copy
--  is checked (same number of marks) and only then is the old table
--  dropped. Runs as ONE transaction: if the check fails, nothing changes.
-- =====================================================================

-- Row-Level Security is forced, so data changes need the system role.
SELECT set_config('app.role', 'system', true);

-- CreateTable
CREATE TABLE "attendance_months" (
    "student_id" INTEGER NOT NULL,
    "month" VARCHAR(7) NOT NULL,
    "school_id" INTEGER NOT NULL,
    "days_data" JSONB NOT NULL DEFAULT '{}',
    "days_meta" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "attendance_months_pkey" PRIMARY KEY ("student_id","month")
);

-- CreateIndex
CREATE INDEX "attendance_months_school_id_month_idx" ON "attendance_months"("school_id", "month");

-- AddForeignKey
ALTER TABLE "attendance_months" ADD CONSTRAINT "attendance_months_school_id_student_id_fkey" FOREIGN KEY ("school_id", "student_id") REFERENCES "students"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_months" ADD CONSTRAINT "attendance_months_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------
--  Hand-written: keep the JSON well-formed
-- ---------------------------------------------------------------------
-- Month is YYYY-MM.
ALTER TABLE "attendance_months" ADD CONSTRAINT "attendance_months_month_check"
  CHECK ("month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
-- Both columns are JSON objects; days_data keys are days 1..31 and values P or A.
ALTER TABLE "attendance_months" ADD CONSTRAINT "attendance_months_days_check" CHECK (
  jsonb_typeof("days_data") = 'object'
  AND jsonb_typeof("days_meta") = 'object'
  AND NOT jsonb_path_exists("days_data", '$.keyvalue() ? (!(@.key like_regex "^([1-9]|[12][0-9]|3[01])$") || (@.value != "P" && @.value != "A"))')
);

-- ---------------------------------------------------------------------
--  Copy every daily mark into its student's month row
-- ---------------------------------------------------------------------
INSERT INTO "attendance_months" ("student_id", "month", "school_id", "days_data", "days_meta")
SELECT a."student_id",
       to_char(a."date", 'YYYY-MM'),
       a."school_id",
       jsonb_object_agg(extract(day FROM a."date")::int::text,
                        CASE a."status" WHEN 'PRESENT' THEN 'P' ELSE 'A' END),
       jsonb_object_agg(extract(day FROM a."date")::int::text,
                        CASE WHEN a."marked_by_id" IS NULL
                             THEN jsonb_build_array(floor(extract(epoch FROM a."marked_at"))::bigint,
                                                    CASE a."source" WHEN 'QR_SCAN' THEN 'qr' WHEN 'MANUAL' THEN 'manual' ELSE 'auto' END)
                             ELSE jsonb_build_array(floor(extract(epoch FROM a."marked_at"))::bigint,
                                                    CASE a."source" WHEN 'QR_SCAN' THEN 'qr' WHEN 'MANUAL' THEN 'manual' ELSE 'auto' END,
                                                    a."marked_by_id")
                        END)
FROM "attendance" a
GROUP BY a."student_id", to_char(a."date", 'YYYY-MM'), a."school_id";

-- Check the copy before removing anything: same number of marks, present and absent.
DO $$
DECLARE
  old_p bigint; old_a bigint; new_p bigint; new_a bigint;
BEGIN
  SELECT count(*) FILTER (WHERE "status" = 'PRESENT'), count(*) FILTER (WHERE "status" = 'ABSENT')
    INTO old_p, old_a FROM "attendance";
  SELECT count(*) FILTER (WHERE e.value = 'P'), count(*) FILTER (WHERE e.value = 'A')
    INTO new_p, new_a FROM "attendance_months" m, jsonb_each_text(m."days_data") e;
  IF old_p <> new_p OR old_a <> new_a THEN
    RAISE EXCEPTION 'Attendance copy check failed: old % present / % absent, new % present / % absent', old_p, old_a, new_p, new_a;
  END IF;
  RAISE NOTICE 'Attendance copied: % present and % absent marks', new_p, new_a;
END
$$;

-- ---------------------------------------------------------------------
--  The old daily table goes
-- ---------------------------------------------------------------------
-- DropForeignKey
ALTER TABLE "attendance" DROP CONSTRAINT "attendance_marked_by_id_fkey";

-- DropForeignKey
ALTER TABLE "attendance" DROP CONSTRAINT "attendance_school_id_fkey";

-- DropForeignKey
ALTER TABLE "attendance" DROP CONSTRAINT "attendance_school_id_student_id_fkey";

-- DropTable
DROP TABLE "attendance";

-- DropEnum
DROP TYPE "attendance_source";

-- DropEnum
DROP TYPE "attendance_status";

-- ---------------------------------------------------------------------
--  Row-Level Security: same rules the old table had
-- ---------------------------------------------------------------------
ALTER TABLE "attendance_months" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "attendance_months" FORCE ROW LEVEL SECURITY;

-- Super Admin + system: whole platform.
CREATE POLICY platform_all ON "attendance_months"
  USING ((SELECT app_is_platform())) WITH CHECK ((SELECT app_is_platform()));
-- School Admin: own school only.
CREATE POLICY school_all ON "attendance_months"
  USING ("school_id" = (SELECT app_current_school_id()))
  WITH CHECK ("school_id" = (SELECT app_current_school_id()));
-- Counter operator: own school's attendance only.
CREATE POLICY counter_all ON "attendance_months"
  USING ("school_id" = (SELECT app_counter_school_id()))
  WITH CHECK ("school_id" = (SELECT app_counter_school_id()));

-- The limited runtime role (where it exists) may read and write rows.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'attendance_runtime') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "attendance_months" TO attendance_runtime';
  END IF;
END
$$;
