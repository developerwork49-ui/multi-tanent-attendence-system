-- CreateEnum
CREATE TYPE "student_gender" AS ENUM ('MALE', 'FEMALE', 'OTHER');

-- AlterTable (hand-edited: add, fill from the existing names, then require)
ALTER TABLE "class_groups" ADD COLUMN     "grade" VARCHAR(100),
ADD COLUMN     "section" VARCHAR(50);

-- Existing classes keep their full name. "Grade 5 - A" becomes grade
-- "Grade 5" + section "A"; any other name becomes a grade with no sections.
-- (Row-Level Security is forced, so data changes need the system role.)
SELECT set_config('app.role', 'system', true);
UPDATE "class_groups" c SET "grade" = x.m[1], "section" = x.m[2]
  FROM (SELECT "id", regexp_match("name", '^(.*[^ ]) - ([^ ][^-]*[^ ]|[^ -])$') AS m FROM "class_groups") x
  WHERE x."id" = c."id" AND x.m IS NOT NULL AND length(x.m[2]) <= 50;
UPDATE "class_groups" SET "grade" = "name" WHERE "grade" IS NULL;
ALTER TABLE "class_groups" ALTER COLUMN "grade" SET NOT NULL;

-- AlterTable
ALTER TABLE "students" ADD COLUMN     "date_of_birth" DATE,
ADD COLUMN     "gender" "student_gender",
ADD COLUMN     "guardian_name" VARCHAR(200),
ADD COLUMN     "guardian_phone" VARCHAR(40),
ADD COLUMN     "roll_no" VARCHAR(20);

-- CreateTable
CREATE TABLE "teachers" (
    "id" SERIAL NOT NULL,
    "school_id" INTEGER NOT NULL,
    "full_name" VARCHAR(200) NOT NULL,
    "employee_code" VARCHAR(50),
    "phone" VARCHAR(40),
    "email" VARCHAR(254),
    "subjects" VARCHAR(300),
    "qualification" VARCHAR(200),
    "class_group_id" INTEGER,
    "joined_on" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "notes" VARCHAR(1000),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "teachers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "school_settings" (
    "school_id" INTEGER NOT NULL,
    "principal_name" VARCHAR(200),
    "phone" VARCHAR(40),
    "email" VARCHAR(254),
    "address" VARCHAR(500),
    "website" VARCHAR(200),
    "attendance_start_minute" SMALLINT,
    "attendance_end_minute" SMALLINT,
    "grace_minutes" SMALLINT NOT NULL DEFAULT 30,
    "working_days" SMALLINT NOT NULL DEFAULT 127,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "school_settings_pkey" PRIMARY KEY ("school_id")
);

-- CreateIndex
CREATE INDEX "teachers_school_id_full_name_idx" ON "teachers"("school_id", "full_name");

-- CreateIndex
CREATE UNIQUE INDEX "teachers_school_id_employee_code_key" ON "teachers"("school_id", "employee_code");

-- CreateIndex
CREATE INDEX "class_groups_school_id_grade_idx" ON "class_groups"("school_id", "grade");

-- AddForeignKey
ALTER TABLE "teachers" ADD CONSTRAINT "teachers_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teachers" ADD CONSTRAINT "teachers_school_id_class_group_id_fkey" FOREIGN KEY ("school_id", "class_group_id") REFERENCES "class_groups"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "school_settings" ADD CONSTRAINT "school_settings_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =====================================================================
--  Hand-written: safety rules
-- =====================================================================
ALTER TABLE "class_groups" ADD CONSTRAINT "class_groups_name_parts_check"
  CHECK ("name" = "grade" || CASE WHEN "section" IS NULL THEN '' ELSE ' - ' || "section" END);
ALTER TABLE "class_groups" ADD CONSTRAINT "class_groups_grade_check" CHECK (length(trim("grade")) > 0 AND "grade" = trim("grade"));
ALTER TABLE "class_groups" ADD CONSTRAINT "class_groups_section_check" CHECK ("section" IS NULL OR (length(trim("section")) > 0 AND "section" = trim("section")));

-- A roll number is unique within its class section.
CREATE UNIQUE INDEX "students_roll_no_per_class" ON "students" ("school_id", "class_group_id", lower("roll_no"))
  WHERE "roll_no" IS NOT NULL AND "class_group_id" IS NOT NULL;
ALTER TABLE "students" ADD CONSTRAINT "students_roll_no_check" CHECK ("roll_no" IS NULL OR length(trim("roll_no")) > 0);
ALTER TABLE "students" ADD CONSTRAINT "students_dob_check" CHECK ("date_of_birth" IS NULL OR "date_of_birth" BETWEEN DATE '1950-01-01' AND DATE '2100-01-01');

ALTER TABLE "teachers" ADD CONSTRAINT "teachers_name_check" CHECK (length(trim("full_name")) > 1);
ALTER TABLE "teachers" ADD CONSTRAINT "teachers_email_check" CHECK ("email" IS NULL OR ("email" = lower("email") AND position('@' in "email") > 1));

ALTER TABLE "school_settings" ADD CONSTRAINT "school_settings_minutes_check" CHECK (
  ("attendance_start_minute" IS NULL AND "attendance_end_minute" IS NULL)
  OR ("attendance_start_minute" IS NOT NULL AND "attendance_end_minute" IS NOT NULL
      AND "attendance_start_minute" BETWEEN 0 AND 1439 AND "attendance_end_minute" BETWEEN 1 AND 1439
      AND "attendance_start_minute" < "attendance_end_minute")
);
ALTER TABLE "school_settings" ADD CONSTRAINT "school_settings_grace_check" CHECK ("grace_minutes" BETWEEN 0 AND 240);
ALTER TABLE "school_settings" ADD CONSTRAINT "school_settings_days_check" CHECK ("working_days" BETWEEN 1 AND 127);
ALTER TABLE "school_settings" ADD CONSTRAINT "school_settings_email_check" CHECK ("email" IS NULL OR ("email" = lower("email") AND position('@' in "email") > 1));

-- =====================================================================
--  Hand-written: Row-Level Security (each school only sees its own)
-- =====================================================================
ALTER TABLE "teachers"        ENABLE ROW LEVEL SECURITY; ALTER TABLE "teachers"        FORCE ROW LEVEL SECURITY;
ALTER TABLE "school_settings" ENABLE ROW LEVEL SECURITY; ALTER TABLE "school_settings" FORCE ROW LEVEL SECURITY;

CREATE POLICY platform_all ON "teachers"        USING ((SELECT app_is_platform())) WITH CHECK ((SELECT app_is_platform()));
CREATE POLICY platform_all ON "school_settings" USING ((SELECT app_is_platform())) WITH CHECK ((SELECT app_is_platform()));

CREATE POLICY school_all ON "teachers"
  USING ("school_id" = (SELECT app_current_school_id()))
  WITH CHECK ("school_id" = (SELECT app_current_school_id()));
CREATE POLICY school_all ON "school_settings"
  USING ("school_id" = (SELECT app_current_school_id()))
  WITH CHECK ("school_id" = (SELECT app_current_school_id()));

-- =====================================================================
--  Correction of a Phase 16 rule: a CHECK that evaluates to NULL counts
--  as passed, so a proof file without its size or type slipped through.
--  Require every proof column explicitly.
-- =====================================================================
ALTER TABLE "payment_submissions" DROP CONSTRAINT "payment_submissions_proof_check";
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_proof_check" CHECK (
  ("proof_data" IS NULL AND "proof_bytes" IS NULL AND "proof_content_type" IS NULL)
  OR (
    "proof_data" IS NOT NULL AND "proof_bytes" IS NOT NULL AND "proof_content_type" IS NOT NULL
    AND "proof_bytes" = octet_length("proof_data")
    AND "proof_bytes" BETWEEN 1 AND 2097152
    AND "proof_content_type" IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
  )
);
