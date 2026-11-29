-- =====================================================================
--  Removed features: Teachers (the table was empty) and Demo data.
--  The audit log is append-only again for everyone (the demo exception
--  depended on schools.is_demo, so it goes first).
-- =====================================================================
DROP POLICY IF EXISTS platform_delete_demo ON "audit_logs";

-- DropForeignKey
ALTER TABLE "teachers" DROP CONSTRAINT "teachers_school_id_class_group_id_fkey";

-- DropForeignKey
ALTER TABLE "teachers" DROP CONSTRAINT "teachers_school_id_fkey";

-- AlterTable
ALTER TABLE "plans" DROP COLUMN "is_demo";

-- AlterTable
ALTER TABLE "schools" DROP COLUMN "is_demo";

-- AlterTable
ALTER TABLE "students" ADD COLUMN     "cnic" VARCHAR(15);

-- DropTable
DROP TABLE "teachers";

-- CreateTable
CREATE TABLE "card_lookups" (
    "id" SERIAL NOT NULL,
    "ip_hash" CHAR(64) NOT NULL,
    "cnic_hash" CHAR(64) NOT NULL,
    "found" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "card_lookups_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "card_lookups_ip_hash_created_at_idx" ON "card_lookups"("ip_hash", "created_at");

-- CreateIndex
CREATE INDEX "card_lookups_cnic_hash_created_at_idx" ON "card_lookups"("cnic_hash", "created_at");

-- CreateIndex
CREATE INDEX "students_cnic_idx" ON "students"("cnic");

-- CreateIndex
CREATE UNIQUE INDEX "students_school_id_cnic_key" ON "students"("school_id", "cnic");


-- =====================================================================
--  Hand-written: CNIC format (always 12345-1234567-1)
-- =====================================================================
ALTER TABLE "students" ADD CONSTRAINT "students_cnic_check" CHECK ("cnic" IS NULL OR "cnic" ~ '^[0-9]{5}-[0-9]{7}-[0-9]$');

-- =====================================================================
--  Public student card (/student-card).
--
--  The app declares app.role = 'student_card' together with the CNIC and
--  date of birth the visitor typed. The database then shows ONLY the
--  active student with exactly that CNIC and date of birth, their class
--  and their (active) school - nothing else, and nothing can be changed.
-- =====================================================================
CREATE FUNCTION app_card_cnic() RETURNS text
  LANGUAGE sql STABLE
  AS $$ SELECT CASE WHEN current_setting('app.role', true) = 'student_card'
                    THEN nullif(current_setting('app.card_cnic', true), '') END $$;

CREATE FUNCTION app_card_dob() RETURNS date
  LANGUAGE sql STABLE
  AS $$ SELECT CASE WHEN current_setting('app.role', true) = 'student_card'
                    THEN nullif(current_setting('app.card_dob', true), '')::date END $$;

CREATE POLICY card_read ON "students" FOR SELECT
  USING ("cnic" = (SELECT app_card_cnic()) AND "date_of_birth" = (SELECT app_card_dob()) AND "status" = 'ACTIVE');
CREATE POLICY card_read ON "class_groups" FOR SELECT
  USING ((SELECT app_card_cnic()) IS NOT NULL AND "id" IN (
    SELECT "class_group_id" FROM "students"
    WHERE "cnic" = (SELECT app_card_cnic()) AND "date_of_birth" = (SELECT app_card_dob()) AND "status" = 'ACTIVE'));
CREATE POLICY card_read ON "schools" FOR SELECT
  USING ((SELECT app_card_cnic()) IS NOT NULL AND "status" = 'ACTIVE' AND "id" IN (
    SELECT "school_id" FROM "students"
    WHERE "cnic" = (SELECT app_card_cnic()) AND "date_of_birth" = (SELECT app_card_dob()) AND "status" = 'ACTIVE'));

-- Attempt log for rate limiting: internal bookkeeping (system scope) only.
ALTER TABLE "card_lookups" ENABLE ROW LEVEL SECURITY; ALTER TABLE "card_lookups" FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_all ON "card_lookups" USING ((SELECT app_is_platform())) WITH CHECK ((SELECT app_is_platform()));
