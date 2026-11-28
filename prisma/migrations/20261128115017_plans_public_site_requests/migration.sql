-- CreateEnum
CREATE TYPE "request_type" AS ENUM ('NEW_SCHOOL', 'UPGRADE');

-- CreateEnum
CREATE TYPE "request_status" AS ENUM ('PENDING_REVIEW', 'AWAITING_PAYMENT', 'PAYMENT_SUBMITTED', 'COMPLETED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "email_status" AS ENUM ('QUEUED', 'SENT', 'FAILED');

-- AlterTable
ALTER TABLE "plans" ADD COLUMN     "features" VARCHAR(200)[] DEFAULT ARRAY[]::VARCHAR(200)[],
ADD COLUMN     "sort_order" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "student_limit" INTEGER;

-- AlterTable
ALTER TABLE "subscriptions" ADD COLUMN     "student_limit" INTEGER;

-- CreateTable
CREATE TABLE "subscription_requests" (
    "id" SERIAL NOT NULL,
    "type" "request_type" NOT NULL,
    "status" "request_status" NOT NULL DEFAULT 'PENDING_REVIEW',
    "school_id" INTEGER,
    "requested_plan_id" INTEGER NOT NULL,
    "approved_plan_id" INTEGER,
    "school_name" VARCHAR(200) NOT NULL,
    "contact_name" VARCHAR(200) NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "phone" VARCHAR(40) NOT NULL,
    "city" VARCHAR(100),
    "expected_students" INTEGER,
    "message" VARCHAR(2000),
    "status_token_hash" CHAR(64) NOT NULL,
    "ip_address" VARCHAR(45),
    "reviewed_by_id" INTEGER,
    "reviewed_at" TIMESTAMPTZ(3),
    "decision_note" VARCHAR(1000),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "subscription_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_messages" (
    "id" UUID NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "phone" VARCHAR(40),
    "school_name" VARCHAR(200),
    "message" VARCHAR(4000) NOT NULL,
    "ip_address" VARCHAR(45),
    "is_handled" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "email_outbox" (
    "id" SERIAL NOT NULL,
    "to_address" VARCHAR(254) NOT NULL,
    "subject" VARCHAR(200) NOT NULL,
    "body" VARCHAR(20000) NOT NULL,
    "kind" VARCHAR(60) NOT NULL,
    "status" "email_status" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(1000),
    "request_id" INTEGER,
    "contact_message_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(3),

    CONSTRAINT "email_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "subscription_requests_status_token_hash_key" ON "subscription_requests"("status_token_hash");

-- CreateIndex
CREATE INDEX "subscription_requests_status_created_at_idx" ON "subscription_requests"("status", "created_at");

-- CreateIndex
CREATE INDEX "subscription_requests_school_id_idx" ON "subscription_requests"("school_id");

-- CreateIndex
CREATE INDEX "subscription_requests_ip_address_created_at_idx" ON "subscription_requests"("ip_address", "created_at");

-- CreateIndex
CREATE INDEX "subscription_requests_email_created_at_idx" ON "subscription_requests"("email", "created_at");

-- CreateIndex
CREATE INDEX "contact_messages_created_at_idx" ON "contact_messages"("created_at");

-- CreateIndex
CREATE INDEX "contact_messages_ip_address_created_at_idx" ON "contact_messages"("ip_address", "created_at");

-- CreateIndex
CREATE INDEX "email_outbox_status_created_at_idx" ON "email_outbox"("status", "created_at");

-- CreateIndex
CREATE INDEX "email_outbox_request_id_idx" ON "email_outbox"("request_id");

-- CreateIndex
CREATE INDEX "email_outbox_contact_message_id_idx" ON "email_outbox"("contact_message_id");

-- AddForeignKey
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_school_id_fkey" FOREIGN KEY ("school_id") REFERENCES "schools"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_requested_plan_id_fkey" FOREIGN KEY ("requested_plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_approved_plan_id_fkey" FOREIGN KEY ("approved_plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "subscription_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_contact_message_id_fkey" FOREIGN KEY ("contact_message_id") REFERENCES "contact_messages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =====================================================================
--  Hand-written: safety rules (CHECK constraints)
-- =====================================================================

-- Plans: limits must make sense; at most 20 feature bullets.
ALTER TABLE "plans" ADD CONSTRAINT "plans_student_limit_check" CHECK ("student_limit" IS NULL OR "student_limit" > 0);
ALTER TABLE "plans" ADD CONSTRAINT "plans_features_check" CHECK ("features" IS NOT NULL AND cardinality("features") <= 20);
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_student_limit_check" CHECK ("student_limit" IS NULL OR "student_limit" > 0);

-- Requests
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_email_check" CHECK ("email" = lower("email") AND position('@' in "email") > 1);
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_token_check" CHECK ("status_token_hash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_students_check" CHECK ("expected_students" IS NULL OR "expected_students" BETWEEN 1 AND 1000000);
-- An upgrade always belongs to an existing school.
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_upgrade_school_check" CHECK ("type" <> 'UPGRADE' OR "school_id" IS NOT NULL);
ALTER TABLE "subscription_requests" ADD CONSTRAINT "subscription_requests_names_check" CHECK (length(trim("school_name")) > 0 AND length(trim("contact_name")) > 0 AND length(trim("phone")) > 0);

-- Contact messages and outbox
ALTER TABLE "contact_messages" ADD CONSTRAINT "contact_messages_email_check" CHECK ("email" = lower("email") AND position('@' in "email") > 1);
ALTER TABLE "contact_messages" ADD CONSTRAINT "contact_messages_message_check" CHECK (length(trim("message")) > 0);
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_to_check" CHECK ("to_address" = lower("to_address") AND position('@' in "to_address") > 1);
ALTER TABLE "email_outbox" ADD CONSTRAINT "email_outbox_attempts_check" CHECK ("attempts" >= 0);

-- =====================================================================
--  Hand-written: Row-Level Security for the new tables and for the
--  anonymous public website.
--
--  The public website runs with app.role = 'public'. It may:
--    - read ACTIVE plans (the pricing page),
--    - add a NEW_SCHOOL request in its initial state (and read back only
--      the request whose private status token it holds, via
--      app.request_token_hash),
--    - add a contact message (never read any back).
--  Every other table stays invisible to it (existing policies don't
--  match the 'public' role, so they fail closed).
-- =====================================================================

-- The status-link token hash the current request presented (NULL if none).
CREATE FUNCTION app_request_token_hash() RETURNS text
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.request_token_hash', true), '') $$;

ALTER TABLE "subscription_requests" ENABLE ROW LEVEL SECURITY; ALTER TABLE "subscription_requests" FORCE ROW LEVEL SECURITY;
ALTER TABLE "contact_messages"      ENABLE ROW LEVEL SECURITY; ALTER TABLE "contact_messages"      FORCE ROW LEVEL SECURITY;
ALTER TABLE "email_outbox"          ENABLE ROW LEVEL SECURITY; ALTER TABLE "email_outbox"          FORCE ROW LEVEL SECURITY;

-- Super Admin + internal system tasks: full access.
CREATE POLICY platform_all ON "subscription_requests" USING ((SELECT app_is_platform())) WITH CHECK ((SELECT app_is_platform()));
CREATE POLICY platform_all ON "contact_messages"      USING ((SELECT app_is_platform())) WITH CHECK ((SELECT app_is_platform()));
CREATE POLICY platform_all ON "email_outbox"          USING ((SELECT app_is_platform())) WITH CHECK ((SELECT app_is_platform()));

-- Public pricing page: active plans only.
CREATE POLICY public_read ON "plans" FOR SELECT
  USING ((SELECT app_current_role()) = 'public' AND "is_active");

-- Public request form: only brand-new, unreviewed requests for an active plan.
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
    AND EXISTS (SELECT 1 FROM "plans" p WHERE p."id" = "requested_plan_id" AND p."is_active")
  );

-- Public status page: only the request matching the presented token.
CREATE POLICY public_read_own ON "subscription_requests" FOR SELECT
  USING ((SELECT app_current_role()) = 'public' AND "status_token_hash" = (SELECT app_request_token_hash()));

-- Public contact form: add only, never read back.
CREATE POLICY public_insert ON "contact_messages" FOR INSERT
  WITH CHECK ((SELECT app_current_role()) = 'public' AND NOT "is_handled");
