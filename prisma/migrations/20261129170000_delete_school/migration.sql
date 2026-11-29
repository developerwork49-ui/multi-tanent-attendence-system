-- Permanently deleting a school (Super Admin) keeps the platform audit log:
-- the school's past entries stay, with school_id set to NULL, and the
-- log itself remains append-only (nobody can change or delete entries).

-- DropForeignKey
ALTER TABLE "audit_logs" DROP CONSTRAINT "audit_logs_school_id_fkey";

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE SET NULL ON UPDATE CASCADE;

