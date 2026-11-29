-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN     "db_limit_bytes" BIGINT;

-- CreateTable
CREATE TABLE "db_size_snapshots" (
    "id" SERIAL NOT NULL,
    "taken_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "database_bytes" BIGINT NOT NULL,
    "tables" JSONB NOT NULL,

    CONSTRAINT "db_size_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "db_size_snapshots_taken_at_idx" ON "db_size_snapshots"("taken_at");

-- =====================================================================
--  Hand-written: rules and Row-Level Security (platform only)
-- =====================================================================
ALTER TABLE "db_size_snapshots" ADD CONSTRAINT "db_size_snapshots_bytes_check" CHECK ("database_bytes" >= 0);
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_db_limit_check" CHECK ("db_limit_bytes" IS NULL OR "db_limit_bytes" > 0);

ALTER TABLE "db_size_snapshots" ENABLE ROW LEVEL SECURITY; ALTER TABLE "db_size_snapshots" FORCE ROW LEVEL SECURITY;
CREATE POLICY platform_all ON "db_size_snapshots" USING ((SELECT app_is_platform())) WITH CHECK ((SELECT app_is_platform()));
