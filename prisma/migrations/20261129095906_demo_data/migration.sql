-- AlterTable
ALTER TABLE "plans" ADD COLUMN     "is_demo" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "schools" ADD COLUMN     "is_demo" BOOLEAN NOT NULL DEFAULT false;

-- =====================================================================
--  Hand-written: the audit log stays append-only. The single exception:
--  removing a DEMO school also removes that school's audit entries
--  (platform scope only). Real schools' entries can never be deleted.
-- =====================================================================
CREATE POLICY platform_delete_demo ON "audit_logs" FOR DELETE
  USING ((SELECT app_is_platform()) AND "school_id" IN (SELECT "id" FROM "schools" WHERE "is_demo"));
