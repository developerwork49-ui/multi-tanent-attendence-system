-- CreateTable
CREATE TABLE "attendance_days" (
    "school_id" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'FINALIZED',
    "finalized_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finalized_by_id" INTEGER,
    "forced" BOOLEAN NOT NULL DEFAULT false,
    "absent_count" INTEGER NOT NULL DEFAULT 0,
    "waiting_devices" JSONB,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "attendance_days_pkey" PRIMARY KEY ("school_id","date")
);

-- AddForeignKey
ALTER TABLE "attendance_days" ADD CONSTRAINT "attendance_days_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attendance_days" ADD CONSTRAINT "attendance_days_finalized_by_id_fkey" FOREIGN KEY ("finalized_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- =====================================================================
--  Hand-written: rules and Row-Level Security
--
--  School Admin: full control of its own school's days.
--  Counter: may read and close (finalize) its own school's days - the
--  counter's sync triggers automatic closing - but never reopen one.
-- =====================================================================
ALTER TABLE "attendance_days" ADD CONSTRAINT "attendance_days_status_check" CHECK ("status" IN ('FINALIZED', 'REOPENED'));
ALTER TABLE "attendance_days" ADD CONSTRAINT "attendance_days_absent_check" CHECK ("absent_count" >= 0);

ALTER TABLE "attendance_days" ENABLE ROW LEVEL SECURITY; ALTER TABLE "attendance_days" FORCE ROW LEVEL SECURITY;

CREATE POLICY platform_all ON "attendance_days" USING ((SELECT app_is_platform())) WITH CHECK ((SELECT app_is_platform()));
CREATE POLICY school_all ON "attendance_days"
  USING ("school_id" = (SELECT app_current_school_id()))
  WITH CHECK ("school_id" = (SELECT app_current_school_id()));
CREATE POLICY counter_read ON "attendance_days" FOR SELECT USING ("school_id" = (SELECT app_counter_school_id()));
CREATE POLICY counter_insert ON "attendance_days" FOR INSERT
  WITH CHECK ("school_id" = (SELECT app_counter_school_id()) AND "status" = 'FINALIZED');
CREATE POLICY counter_update ON "attendance_days" FOR UPDATE
  USING ("school_id" = (SELECT app_counter_school_id()))
  WITH CHECK ("school_id" = (SELECT app_counter_school_id()) AND "status" = 'FINALIZED');
