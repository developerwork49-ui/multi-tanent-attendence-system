-- CreateTable
CREATE TABLE "counter_devices" (
    "id" UUID NOT NULL,
    "school_id" INTEGER NOT NULL,
    "user_id" INTEGER,
    "label" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_synced_at" TIMESTAMPTZ(3),
    "pending_count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "counter_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scan_events" (
    "id" UUID NOT NULL,
    "school_id" INTEGER NOT NULL,
    "device_id" UUID NOT NULL,
    "user_id" INTEGER,
    "student_id" INTEGER,
    "kind" TEXT NOT NULL,
    "scanned_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "date" DATE NOT NULL,
    "result" TEXT NOT NULL,
    "clock_offset_ms" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "scan_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "counter_devices_school_id_is_active_idx" ON "counter_devices"("school_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "counter_devices_school_id_id_key" ON "counter_devices"("school_id", "id");

-- CreateIndex
CREATE INDEX "scan_events_school_id_date_idx" ON "scan_events"("school_id", "date");

-- CreateIndex
CREATE INDEX "scan_events_device_id_received_at_idx" ON "scan_events"("device_id", "received_at");

-- AddForeignKey
ALTER TABLE "counter_devices" ADD CONSTRAINT "counter_devices_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "counter_devices" ADD CONSTRAINT "counter_devices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scan_events" ADD CONSTRAINT "scan_events_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scan_events" ADD CONSTRAINT "scan_events_school_id_device_id_fkey" FOREIGN KEY ("school_id", "device_id") REFERENCES "counter_devices"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scan_events" ADD CONSTRAINT "scan_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- =====================================================================
--  Hand-written: rules the schema can't express
-- =====================================================================
ALTER TABLE "counter_devices" ADD CONSTRAINT "counter_devices_label_check" CHECK (length("label") BETWEEN 1 AND 120);
ALTER TABLE "counter_devices" ADD CONSTRAINT "counter_devices_pending_check" CHECK ("pending_count" >= 0);
ALTER TABLE "scan_events" ADD CONSTRAINT "scan_events_kind_check" CHECK ("kind" IN ('scan', 'arrive'));
ALTER TABLE "scan_events" ADD CONSTRAINT "scan_events_result_check" CHECK (
  "result" IN ('ok', 'duplicate', 'unknown', 'inactive', 'invalid', 'early', 'closed', 'dayoff', 'conflict', 'expired')
);

-- =====================================================================
--  Hand-written: Row-Level Security
--
--  Counter: registers its own devices and ADDS scans for its own school;
--  the scan log is append-only (never changed or deleted by a counter).
--  School Admin: reads its school's devices and scans, may retire or
--  rename a device. Super Admin / system: everything.
-- =====================================================================
ALTER TABLE "counter_devices" ENABLE ROW LEVEL SECURITY; ALTER TABLE "counter_devices" FORCE ROW LEVEL SECURITY;
ALTER TABLE "scan_events"     ENABLE ROW LEVEL SECURITY; ALTER TABLE "scan_events"     FORCE ROW LEVEL SECURITY;

CREATE POLICY platform_all ON "counter_devices" USING ((SELECT app_is_platform())) WITH CHECK ((SELECT app_is_platform()));
CREATE POLICY platform_all ON "scan_events"     USING ((SELECT app_is_platform())) WITH CHECK ((SELECT app_is_platform()));

CREATE POLICY counter_read   ON "counter_devices" FOR SELECT USING ("school_id" = (SELECT app_counter_school_id()));
CREATE POLICY counter_insert ON "counter_devices" FOR INSERT WITH CHECK ("school_id" = (SELECT app_counter_school_id()));
CREATE POLICY counter_update ON "counter_devices" FOR UPDATE
  USING ("school_id" = (SELECT app_counter_school_id()))
  WITH CHECK ("school_id" = (SELECT app_counter_school_id()));
CREATE POLICY counter_read   ON "scan_events" FOR SELECT USING ("school_id" = (SELECT app_counter_school_id()));
CREATE POLICY counter_insert ON "scan_events" FOR INSERT WITH CHECK ("school_id" = (SELECT app_counter_school_id()));

CREATE POLICY school_read   ON "counter_devices" FOR SELECT USING ("school_id" = (SELECT app_current_school_id()));
CREATE POLICY school_update ON "counter_devices" FOR UPDATE
  USING ("school_id" = (SELECT app_current_school_id()))
  WITH CHECK ("school_id" = (SELECT app_current_school_id()));
CREATE POLICY school_read   ON "scan_events" FOR SELECT USING ("school_id" = (SELECT app_current_school_id()));
