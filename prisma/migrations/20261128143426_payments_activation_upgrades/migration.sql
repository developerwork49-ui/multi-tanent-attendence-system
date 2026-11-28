-- CreateEnum
CREATE TYPE "payment_submission_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN     "payment_instructions" VARCHAR(2000);

-- AlterTable
ALTER TABLE "subscription_requests" ADD COLUMN     "activated_at" TIMESTAMPTZ(3),
ADD COLUMN     "admin_user_id" INTEGER,
ADD COLUMN     "amount_due_minor" INTEGER,
ADD COLUMN     "currency" CHAR(3),
ADD COLUMN     "requested_by_id" INTEGER,
ADD COLUMN     "setup_completed_at" TIMESTAMPTZ(3),
ADD COLUMN     "subscription_id" INTEGER;

-- CreateTable
CREATE TABLE "payment_submissions" (
    "id" SERIAL NOT NULL,
    "request_id" INTEGER NOT NULL,
    "school_id" INTEGER,
    "status" "payment_submission_status" NOT NULL DEFAULT 'PENDING',
    "amount_minor" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "method" "payment_method" NOT NULL,
    "reference" VARCHAR(200) NOT NULL,
    "paid_on" DATE NOT NULL,
    "payer_name" VARCHAR(200),
    "note" VARCHAR(1000),
    "proof_content_type" VARCHAR(30),
    "proof_bytes" INTEGER,
    "proof_data" BYTEA,
    "submitted_by_id" INTEGER,
    "ip_address" VARCHAR(45),
    "reviewed_by_id" INTEGER,
    "reviewed_at" TIMESTAMPTZ(3),
    "review_note" VARCHAR(1000),
    "payment_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_submissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_submissions_payment_id_key" ON "payment_submissions"("payment_id");

-- CreateIndex
CREATE INDEX "payment_submissions_request_id_status_idx" ON "payment_submissions"("request_id", "status");

-- CreateIndex
CREATE INDEX "payment_submissions_school_id_idx" ON "payment_submissions"("school_id");

-- CreateIndex
CREATE INDEX "payment_submissions_status_created_at_idx" ON "payment_submissions"("status", "created_at");

-- AddForeignKey
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_admin_user_id_fkey" FOREIGN KEY ("admin_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_school_id_subscription_id_fkey" FOREIGN KEY ("school_id", "subscription_id") REFERENCES "subscriptions"("school_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "subscription_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_submitted_by_id_fkey" FOREIGN KEY ("submitted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =====================================================================
--  Hand-written: safety rules
-- =====================================================================

-- Requests: the amount and plan are fixed on approval; a completed
-- request always points at its school and subscription.
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_amount_check" CHECK ("amount_due_minor" IS NULL OR "amount_due_minor" >= 0);
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_currency_check" CHECK ("currency" IS NULL OR "currency" ~ '^[A-Z]{3}$');
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_approved_check" CHECK (
  "status" NOT IN ('AWAITING_PAYMENT', 'PAYMENT_SUBMITTED', 'COMPLETED')
  OR ("approved_plan_id" IS NOT NULL AND "amount_due_minor" IS NOT NULL AND "currency" IS NOT NULL AND "reviewed_at" IS NOT NULL)
);
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_completed_check" CHECK (
  "status" <> 'COMPLETED' OR ("school_id" IS NOT NULL AND "subscription_id" IS NOT NULL AND "activated_at" IS NOT NULL)
);
-- At most one open request per school (new schools have no school yet).
CREATE UNIQUE INDEX "subscription_requests_one_open_per_school" ON "subscription_requests" ("school_id")
  WHERE "school_id" IS NOT NULL AND "status" IN ('PENDING_REVIEW', 'AWAITING_PAYMENT', 'PAYMENT_SUBMITTED');
-- Lets payment submissions point at "this request of this school" (tenant-safe).
CREATE UNIQUE INDEX "subscription_requests_id_school_id_key" ON "subscription_requests" ("id", "school_id");

-- Payment submissions
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_request_school_fkey"
  FOREIGN KEY ("request_id", "school_id") REFERENCES "subscription_requests" ("id", "school_id") ON DELETE RESTRICT;
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_amount_check" CHECK ("amount_minor" > 0);
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$');
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_reference_check" CHECK (length(trim("reference")) > 0);
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_proof_check" CHECK (
  ("proof_data" IS NULL AND "proof_bytes" IS NULL AND "proof_content_type" IS NULL)
  OR (
    "proof_data" IS NOT NULL
    AND "proof_bytes" = octet_length("proof_data")
    AND "proof_bytes" BETWEEN 1 AND 2097152
    AND "proof_content_type" IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
  )
);
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_review_check" CHECK (
  ("status" = 'PENDING' AND "reviewed_at" IS NULL AND "payment_id" IS NULL)
  OR ("status" = 'APPROVED' AND "reviewed_at" IS NOT NULL AND "payment_id" IS NOT NULL)
  OR ("status" = 'REJECTED' AND "reviewed_at" IS NOT NULL AND "payment_id" IS NULL)
);
-- At most one submission waiting for verification per request.
CREATE UNIQUE INDEX "payment_submissions_one_pending_per_request" ON "payment_submissions" ("request_id") WHERE "status" = 'PENDING';

-- =====================================================================
--  Hand-written: Row-Level Security
-- =====================================================================

-- The public request form may not pre-fill anything a reviewer sets.
DROP POLICY public_insert ON "subscription_requests";
CREATE POLICY public_insert ON "subscription_requests" FOR INSERT
  WITH CHECK (
    (SELECT app_current_role()) = 'public'
    AND "type" = 'NEW_SCHOOL'
    AND "status" = 'PENDING_REVIEW'
    AND "school_id" IS NULL
    AND "approved_plan_id" IS NULL
    AND "reviewed_by_id" IS NULL
    AND "reviewed_at" IS NULL
    AND "decision_note" IS NULL
    AND "amount_due_minor" IS NULL
    AND "currency" IS NULL
    AND "requested_by_id" IS NULL
    AND "admin_user_id" IS NULL
    AND "subscription_id" IS NULL
    AND "activated_at" IS NULL
    AND "setup_completed_at" IS NULL
    AND EXISTS (SELECT 1 FROM "plans" p WHERE p."id" = "requested_plan_id" AND p."is_active")
  );

-- School Admin: see own school's requests; ask for a plan change.
CREATE POLICY school_read ON "subscription_requests" FOR SELECT
  USING ("school_id" = (SELECT app_current_school_id()));
CREATE POLICY school_insert ON "subscription_requests" FOR INSERT
  WITH CHECK (
    "school_id" = (SELECT app_current_school_id())
    AND "type" = 'UPGRADE'
    AND "status" = 'PENDING_REVIEW'
    AND "approved_plan_id" IS NULL
    AND "reviewed_by_id" IS NULL
    AND "reviewed_at" IS NULL
    AND "decision_note" IS NULL
    AND "amount_due_minor" IS NULL
    AND "currency" IS NULL
    AND "admin_user_id" IS NULL
    AND "subscription_id" IS NULL
    AND "activated_at" IS NULL
    AND "setup_completed_at" IS NULL
    AND EXISTS (SELECT 1 FROM "plans" p WHERE p."id" = "requested_plan_id" AND p."is_active")
  );

ALTER TABLE "payment_submissions" ENABLE ROW LEVEL SECURITY; ALTER TABLE "payment_submissions" FORCE ROW LEVEL SECURITY;

CREATE POLICY platform_all ON "payment_submissions" USING ((SELECT app_is_platform())) WITH CHECK ((SELECT app_is_platform()));

-- Customer of a new school (holding the request's status token): add a
-- payment only while that request is approved and waiting for payment.
CREATE POLICY public_insert ON "payment_submissions" FOR INSERT
  WITH CHECK (
    (SELECT app_current_role()) = 'public'
    AND "status" = 'PENDING'
    AND "school_id" IS NULL
    AND "submitted_by_id" IS NULL
    AND "reviewed_by_id" IS NULL
    AND "reviewed_at" IS NULL
    AND "review_note" IS NULL
    AND "payment_id" IS NULL
    AND EXISTS (
      SELECT 1 FROM "subscription_requests" r
      WHERE r."id" = "request_id"
        AND r."status_token_hash" = (SELECT app_request_token_hash())
        AND r."type" = 'NEW_SCHOOL'
        AND r."status" = 'AWAITING_PAYMENT'
    )
  );
CREATE POLICY public_read_own ON "payment_submissions" FOR SELECT
  USING (
    (SELECT app_current_role()) = 'public'
    AND "request_id" IN (SELECT r."id" FROM "subscription_requests" r WHERE r."status_token_hash" = (SELECT app_request_token_hash()))
  );

-- School Admin: see own school's payments; add one for its own approved upgrade.
CREATE POLICY school_read ON "payment_submissions" FOR SELECT
  USING ("school_id" = (SELECT app_current_school_id()));
CREATE POLICY school_insert ON "payment_submissions" FOR INSERT
  WITH CHECK (
    "school_id" = (SELECT app_current_school_id())
    AND "status" = 'PENDING'
    AND "reviewed_by_id" IS NULL
    AND "reviewed_at" IS NULL
    AND "review_note" IS NULL
    AND "payment_id" IS NULL
    AND EXISTS (
      SELECT 1 FROM "subscription_requests" r
      WHERE r."id" = "request_id"
        AND r."school_id" = (SELECT app_current_school_id())
        AND r."type" = 'UPGRADE'
        AND r."status" = 'AWAITING_PAYMENT'
    )
  );
