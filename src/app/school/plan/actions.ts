"use server";

import { refresh } from "next/cache";
import { Prisma } from "@/generated/prisma/client";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb, systemDb } from "@/lib/db";
import { insertAudit } from "@/lib/audit";
import { getClientIp } from "@/lib/auth/session";
import { invalid, readFields, toId, type FormState } from "@/lib/form";
import { dateOnlyToDb, todayInZone } from "@/lib/dates";
import { queueEmails, siteUrl, superAdminAddresses } from "@/lib/email";
import { readProof } from "@/lib/payment-proof";
import { newStatusToken, requestRef } from "@/lib/requests";
import { getPlatformSettings } from "@/lib/settings";
import { paymentAdminAlert, paymentReceivedEmail, planLine } from "@/lib/request-workflow";
import { paidOnProblem, paymentSchema, upgradeSchema } from "@/lib/validation/requests";

/*
 * Plan changes requested by a School Admin. Everything runs in the
 * school's own database scope: the database only accepts an UPGRADE
 * request for this school, and a payment only for this school's request
 * while it is approved and waiting for payment.
 */

/** Ask the platform for a different plan (bigger, smaller or a renewal). */
export async function requestUpgrade(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const values = readFields(formData, ["planId", "note"] as const);
  const parsed = upgradeSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  return sendPlanRequest(user, { planId: parsed.data.planId, note: parsed.data.note ?? null, renewal: false }, values);
}

/**
 * "Renew subscription": asks the platform to renew the school's current
 * (or, once expired, its most recent) plan. Same flow as a plan change:
 * the Super Admin approves, the school pays, the Super Admin verifies the
 * payment, and the subscription is extended by one billing period (from
 * the current end date when renewing early).
 */
export async function requestRenewal(): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const last = await schoolDb(user, (tx) =>
    tx.subscription.findFirst({
      where: { schoolId: user.school.id, status: { in: ["ACTIVE", "TRIAL", "EXPIRED"] } },
      orderBy: { endsAt: "desc" },
      select: { planId: true },
    }),
  );
  if (!last) return { error: "Your school has no plan to renew yet. Choose a plan below." };
  return sendPlanRequest(user, { planId: last.planId, note: null, renewal: true });
}

async function sendPlanRequest(
  user: Awaited<ReturnType<typeof requireSchoolAdmin>>,
  req: { planId: number; note: string | null; renewal: boolean },
  values?: Record<string, string | boolean>,
): Promise<FormState> {
  const ip = await getClientIp();

  let created: { id: number; planText: string };
  try {
    const result = await schoolDb(user, async (tx) => {
      const [plan, school, open] = await Promise.all([
        tx.plan.findFirst({ where: { id: req.planId, isActive: true } }),
        tx.school.findUniqueOrThrow({ where: { id: user.school.id }, select: { name: true, contactPhone: true } }),
        tx.subscriptionRequest.count({ where: { schoolId: user.school.id, status: { in: ["PENDING_REVIEW", "AWAITING_PAYMENT", "PAYMENT_SUBMITTED"] } } }),
      ]);
      if (!plan) {
        return {
          error: req.renewal ? "Your current plan is no longer offered, so it can't be renewed. Please choose a plan below." : "This plan is not available. Please choose another.",
        } as const;
      }
      if (open > 0) return { error: "You already have an open plan request. Finish or cancel it first." } as const;
      const r = await tx.subscriptionRequest.create({
        data: {
          type: "UPGRADE",
          schoolId: user.school.id,
          requestedPlanId: plan.id,
          schoolName: school.name,
          contactName: user.fullName,
          email: user.email,
          phone: school.contactPhone?.trim() || "Not provided",
          message: req.renewal ? `Renewal of the current plan.${req.note ? `\n${req.note}` : ""}` : req.note,
          // Upgrades are followed in the portal; the token is never shown.
          statusTokenHash: newStatusToken().hash,
          requestedById: user.id,
          ipAddress: ip,
        },
        select: { id: true },
      });
      await insertAudit(tx, { action: "request.create", actorUserId: user.id, schoolId: user.school.id, entityType: "request", entityId: r.id, details: { plan: plan.name, type: "UPGRADE", renewal: req.renewal }, ipAddress: ip });
      return { id: r.id, planText: planLine(plan) };
    });
    if ("error" in result) return { error: result.error, ...(values && { values }) };
    created = result;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { error: "You already have an open plan request. Finish or cancel it first.", ...(values && { values }) };
    }
    console.error("plan request failed", error);
    return { error: "Something went wrong. Your request was not sent.", ...(values && { values }) };
  }

  const [base, admins] = await Promise.all([siteUrl(), systemDb(superAdminAddresses).catch(() => [])]);
  const ref = requestRef(created.id);
  await queueEmails(
    admins.map((to) => ({
      to,
      kind: "upgrade.admin_alert",
      requestId: created.id,
      subject: `${req.renewal ? "Renewal request" : "Plan change request"}: ${user.school.name} (${ref})`,
      body: [
        req.renewal ? `${user.school.name} asked to renew their subscription (${ref}).` : `${user.school.name} asked for a plan change (${ref}).`,
        `${req.renewal ? "Plan to renew" : "Requested plan"}: ${created.planText}`,
        `Requested by: ${user.fullName} · ${user.email}`,
        req.note ? `\nNote:\n${req.note}` : null,
        "",
        `Review it in the Super Admin portal: ${base}/super-admin/requests/${created.id}`,
      ]
        .filter((l) => l !== null)
        .join("\n"),
    })),
  );
  refresh();
  return {
    ok: true,
    message: req.renewal
      ? `Renewal request ${ref} sent. We will review it and show the amount to pay here.`
      : `Request ${ref} sent. We will review it and tell you here what happens next.`,
  };
}

/** Send payment details for this school's approved plan change. */
export async function submitUpgradePayment(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const requestId = toId(formData.get("requestId"));
  if (!requestId) return { error: "Invalid request." };
  const values = readFields(formData, ["amount", "method", "reference", "paidOn", "payerName", "note"] as const);
  const parsed = paymentSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const p = parsed.data;
  const dateProblem = paidOnProblem(p.paidOn, todayInZone(user.school.timezone));
  if (dateProblem) return { error: dateProblem, fieldErrors: { paidOn: [dateProblem] }, values };
  const proof = await readProof(formData);
  if (!proof.ok) return { error: proof.error, fieldErrors: { proof: [proof.error] }, values };
  const ip = await getClientIp();

  let r: { id: number; type: "NEW_SCHOOL" | "UPGRADE"; contactName: string; schoolName: string; currency: string };
  try {
    const result = await schoolDb(
      user,
      async (tx) => {
        const req = await tx.subscriptionRequest.findFirst({
          where: { id: requestId },
          select: { id: true, type: true, status: true, contactName: true, schoolName: true, currency: true },
        });
        if (!req || req.type !== "UPGRADE") return "missing" as const;
        if (req.status === "PAYMENT_SUBMITTED") return "pending" as const;
        if (req.status !== "AWAITING_PAYMENT" || !req.currency) return "closed" as const;
        await tx.paymentSubmission.createMany({
          data: [
            {
              requestId: req.id,
              schoolId: user.school.id,
              amountMinor: p.amount,
              currency: req.currency,
              method: p.method,
              reference: p.reference,
              paidOn: dateOnlyToDb(p.paidOn),
              payerName: p.payerName,
              note: p.note,
              proofContentType: proof.proof?.contentType ?? null,
              proofBytes: proof.proof?.data.length ?? null,
              proofData: proof.proof?.data ?? null,
              submittedById: user.id,
              ipAddress: ip,
            },
          ],
        });
        await insertAudit(tx, { action: "payment_submission.create", actorUserId: user.id, schoolId: user.school.id, entityType: "request", entityId: req.id, details: { amountMinor: p.amount, reference: p.reference }, ipAddress: ip });
        return { ...req, currency: req.currency };
      },
      { timeout: 20_000 },
    );
    if (result === "missing") return { error: "Request not found." };
    if (result === "pending") return { error: "We already have payment details for this request and are verifying them." };
    if (result === "closed") return { error: "This request is not waiting for a payment." };
    r = result;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { error: "We already have payment details for this request and are verifying them." };
    }
    console.error("submitUpgradePayment failed", error);
    return { error: "Something went wrong. Your payment details were not saved.", values };
  }

  // Internal bookkeeping: the School Admin may not change the request itself.
  try {
    await systemDb((tx) => tx.subscriptionRequest.updateMany({ where: { id: r.id, schoolId: user.school.id, status: "AWAITING_PAYMENT" }, data: { status: "PAYMENT_SUBMITTED" } }));
  } catch (error) {
    console.error("submitUpgradePayment bookkeeping failed", r.id, error);
  }
  const [base, settings, admins] = await Promise.all([siteUrl(), getPlatformSettings(), systemDb(superAdminAddresses).catch(() => [])]);
  await queueEmails([
    paymentReceivedEmail({ id: r.id, type: r.type, contactName: user.fullName, schoolName: r.schoolName }, user.email, p.amount, r.currency, p.method, p.reference, settings.platformName),
    ...admins.map((to) => paymentAdminAlert({ id: r.id, type: r.type, contactName: r.contactName, schoolName: r.schoolName }, to, p.amount, r.currency, p.reference, base)),
  ]);
  refresh();
  return { ok: true, message: "Thank you. We are verifying your payment; this is not yet a confirmation. The result will appear on this page." };
}

/** Withdraw a plan request that has not been paid yet. */
export async function cancelUpgrade(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const requestId = toId(formData.get("requestId"));
  if (!requestId) return { error: "Invalid request." };
  const ip = await getClientIp();
  // Check ownership in the school's own scope first.
  const req = await schoolDb(user, (tx) => tx.subscriptionRequest.findFirst({ where: { id: requestId }, select: { id: true, status: true } }));
  if (!req) return { error: "Request not found." };
  if (req.status !== "PENDING_REVIEW" && req.status !== "AWAITING_PAYMENT") {
    return { error: req.status === "PAYMENT_SUBMITTED" ? "Your payment is being verified, so this request can't be cancelled now." : "This request is already closed." };
  }
  // Internal bookkeeping (the School Admin may not change requests directly).
  const ok = await systemDb(async (tx) => {
    const n = await tx.subscriptionRequest.updateMany({
      where: { id: req.id, schoolId: user.school.id, status: { in: ["PENDING_REVIEW", "AWAITING_PAYMENT"] } },
      data: { status: "CANCELLED" },
    });
    if (n.count !== 1) return false;
    await insertAudit(tx, { action: "request.cancel", actorUserId: user.id, schoolId: user.school.id, entityType: "request", entityId: req.id, ipAddress: ip });
    return true;
  });
  if (!ok) return { error: "This request could not be cancelled. Please reload the page." };
  refresh();
  return { ok: true, message: "Request cancelled." };
}
