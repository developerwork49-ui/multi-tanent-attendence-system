"use server";

import { refresh } from "next/cache";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb } from "@/lib/db";
import { insertAudit } from "@/lib/audit";
import { getClientIp } from "@/lib/auth/session";
import { Prisma } from "@/generated/prisma/client";
import { invalid, readFields, toId, type FormState } from "@/lib/form";
import { queueEmails, siteUrl, type OutgoingEmail } from "@/lib/email";
import { formatPrice } from "@/lib/plans";
import { getPlatformSettings } from "@/lib/settings";
import { activationSchema, approveSchema, paymentSchema, rejectSchema } from "@/lib/validation/requests";
import {
  WorkflowError,
  activateNewSchool,
  activateUpgrade,
  activatedEmail,
  approvedEmail,
  lockRequest,
  notifySchool,
  paymentRejectedEmail,
  recipientsFor,
  rejectedEmail,
  type NewSchoolDetails,
  type PaymentInput,
} from "@/lib/request-workflow";

/** Marks a website contact message as handled (or back to new). */
export async function setMessageHandled(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSuperAdmin();
  const id = String(formData.get("messageId") ?? "");
  if (!/^[0-9a-f-]{36}$/.test(id)) return { error: "Invalid request." };
  const handled = formData.get("handled") === "true";
  const ip = await getClientIp();
  const ok = await platformDb(user, async (tx) => {
    const n = await tx.contactMessage.updateMany({ where: { id }, data: { isHandled: handled } });
    if (n.count === 0) return false;
    await insertAudit(tx, {
      action: handled ? "contact.handled" : "contact.reopened",
      actorUserId: user.id,
      entityType: "contact_message",
      entityId: id,
      ipAddress: ip,
    });
    return true;
  });
  if (!ok) return { error: "Message not found." };
  refresh();
  return { ok: true };
}

// ---------------------------------------------------------------------
//  Request review: approve / reject / verify payment / activate
// ---------------------------------------------------------------------

/** Every review action returns this; `fieldErrors` points at form fields. */
async function finish(result: FormState, emails: OutgoingEmail[] = []): Promise<FormState> {
  if (result?.ok) {
    await queueEmails(emails);
    refresh();
  }
  return result;
}

function failure(error: unknown, values?: Record<string, string>): FormState {
  if (error instanceof WorkflowError) {
    return { error: error.message, fieldErrors: error.field ? { [error.field]: [error.message] } : undefined, values };
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return { error: "That web name or email is already in use. Please choose another.", values };
  }
  console.error("request review failed", error);
  return { error: "Something went wrong. Nothing was changed.", values };
}

/** Approve a request, optionally with a different plan and amount than requested. */
export async function approveRequest(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSuperAdmin();
  const requestId = toId(formData.get("requestId"));
  if (!requestId) return { error: "Invalid request." };
  const values = readFields(formData, ["planId", "amount", "note"] as const);
  const parsed = approveSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const input = parsed.data;
  const ip = await getClientIp();
  const [settings, base] = await Promise.all([getPlatformSettings(), siteUrl()]);
  const emails: OutgoingEmail[] = [];

  try {
    const result = await platformDb(user, async (tx) => {
      const r = await lockRequest(tx, requestId);
      if (r.status !== "PENDING_REVIEW") throw new WorkflowError("This request has already been reviewed.");
      const plan = await tx.plan.findUnique({ where: { id: input.planId } });
      if (!plan || !plan.isActive) throw new WorkflowError("Choose an available plan.", "planId");
      if (r.type === "UPGRADE" && !r.schoolId) throw new WorkflowError("This request has no school.");

      await tx.subscriptionRequest.update({
        where: { id: r.id },
        data: {
          status: "AWAITING_PAYMENT",
          approvedPlanId: plan.id,
          amountDueMinor: input.amount,
          currency: plan.currency,
          reviewedById: user.id,
          reviewedAt: new Date(),
          decisionNote: input.note,
        },
      });
      await insertAudit(tx, {
        action: "request.approve",
        actorUserId: user.id,
        schoolId: r.schoolId,
        entityType: "request",
        entityId: r.id,
        details: { plan: plan.name, requestedPlan: r.requestedPlan.name, amountMinor: input.amount },
        ipAddress: ip,
      });
      const changed = plan.id !== r.requestedPlanId;
      for (const to of await recipientsFor(tx, r)) {
        emails.push(approvedEmail(r, to, plan, input.amount, plan.currency, settings.paymentInstructions, changed, settings.platformName));
      }

      // A free plan change for an existing school needs no payment: finish it now.
      if (input.amount === 0 && r.type === "UPGRADE") {
        const locked = await lockRequest(tx, r.id);
        const done = await activateUpgrade(tx, locked, { actorId: user.id, ip, payment: null, submissionId: null, removeCustomQuota: false });
        for (const to of await recipientsFor(tx, r)) emails.push(activatedEmail(r, to, done.plan, done.endsOn, null, settings.platformName, base));
        return { ok: true, message: `Approved and activated: ${plan.name} (no payment needed).` };
      }
      if (r.type === "UPGRADE" && r.schoolId) {
        await notifySchool(
          tx,
          r.schoolId,
          user.id,
          "Your plan change was approved",
          `Approved plan: ${plan.name}. Amount due: ${formatPrice(input.amount, plan.currency)}. Open My plan to see how to pay and to send your payment details.`,
          true,
        );
      }
      return { ok: true, message: `Approved: ${plan.name}, ${formatPrice(input.amount, plan.currency)} due. The customer has been told how to pay.` };
    });
    return finish(result, emails);
  } catch (error) {
    return failure(error, values);
  }
}

/** Reject a request (before it is completed). The reason is shown to the customer. */
export async function rejectRequest(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSuperAdmin();
  const requestId = toId(formData.get("requestId"));
  if (!requestId) return { error: "Invalid request." };
  const values = readFields(formData, ["reason"] as const);
  const parsed = rejectSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const { reason } = parsed.data;
  const ip = await getClientIp();
  const settings = await getPlatformSettings();
  const emails: OutgoingEmail[] = [];

  try {
    const result = await platformDb(user, async (tx) => {
      const r = await lockRequest(tx, requestId);
      if (!["PENDING_REVIEW", "AWAITING_PAYMENT", "PAYMENT_SUBMITTED"].includes(r.status)) throw new WorkflowError("This request is already closed.");
      const now = new Date();
      // Any payment still waiting for verification is closed too.
      await tx.paymentSubmission.updateMany({
        where: { requestId: r.id, status: "PENDING" },
        data: { status: "REJECTED", reviewedById: user.id, reviewedAt: now, reviewNote: "The request was not approved." },
      });
      await tx.subscriptionRequest.update({
        where: { id: r.id },
        data: { status: "REJECTED", reviewedById: user.id, reviewedAt: now, decisionNote: reason },
      });
      await insertAudit(tx, { action: "request.reject", actorUserId: user.id, schoolId: r.schoolId, entityType: "request", entityId: r.id, details: { reason }, ipAddress: ip });
      if (r.type === "UPGRADE" && r.schoolId) {
        await notifySchool(tx, r.schoolId, user.id, "Your plan change was not approved", `Reason: ${reason}`, true);
      }
      for (const to of await recipientsFor(tx, r)) emails.push(rejectedEmail(r, to, reason, settings.platformName));
      return { ok: true, message: "Request rejected. The customer has been told why." };
    });
    return finish(result, emails);
  } catch (error) {
    return failure(error, values);
  }
}

const ACTIVATE_FIELDS = ["mode", "submissionId", "amount", "method", "reference", "paidOn", "slug", "timezone", "adminName", "adminEmail"] as const;

/**
 * Verifies the payment and activates: a new school is created, or the
 * school's plan is changed. `mode`:
 *   submission - the customer's pending payment details are correct
 *   manual     - the payment arrived another way (e.g. cash); enter it here
 *   free       - the approved amount is 0, nothing to pay
 */
export async function activateRequest(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSuperAdmin();
  const requestId = toId(formData.get("requestId"));
  if (!requestId) return { error: "Invalid request." };
  const values = readFields(formData, ACTIVATE_FIELDS);
  const mode = values.mode;
  if (mode !== "submission" && mode !== "manual" && mode !== "free") return { error: "Invalid request." };
  const removeCustomQuota = formData.get("removeCustomQuota") === "on";

  let manual: PaymentInput | null = null;
  if (mode === "manual") {
    const p = paymentSchema.safeParse({ ...values, payerName: "", note: "" });
    if (!p.success) return invalid(p.error, values);
    manual = { amountMinor: p.data.amount, currency: "", method: p.data.method, reference: p.data.reference, paidOn: p.data.paidOn, note: "Entered by the Super Admin" };
  }
  const submissionId = mode === "submission" ? toId(values.submissionId) : null;
  if (mode === "submission" && !submissionId) return { error: "Invalid request." };

  // New schools need their web name, time zone and admin login: check them
  // BEFORE anything is changed (the type is re-checked inside the transaction).
  const kind = await platformDb(user, (tx) => tx.subscriptionRequest.findUnique({ where: { id: requestId }, select: { type: true } }));
  if (!kind) return { error: "Request not found." };
  let details: NewSchoolDetails | null = null;
  if (kind.type === "NEW_SCHOOL") {
    const d = activationSchema.safeParse(values);
    if (!d.success) return invalid(d.error, values);
    details = d.data;
  }

  const ip = await getClientIp();
  const [settings, base] = await Promise.all([getPlatformSettings(), siteUrl()]);
  const emails: OutgoingEmail[] = [];

  try {
    const result = await platformDb(user, async (tx) => {
      const r = await lockRequest(tx, requestId);
      if (r.status !== "AWAITING_PAYMENT" && r.status !== "PAYMENT_SUBMITTED") throw new WorkflowError("This request is not waiting for payment.");
      if (r.amountDueMinor === null || !r.currency) throw new WorkflowError("This request has not been approved yet.");
      if (mode === "free" && r.amountDueMinor !== 0) throw new WorkflowError("A payment is due for this request.");

      let payment: PaymentInput | null = null;
      if (mode === "submission") {
        const s = await tx.paymentSubmission.findFirst({ where: { id: submissionId!, requestId: r.id, status: "PENDING" } });
        if (!s) throw new WorkflowError("This payment was already reviewed. Please reload the page.");
        payment = { amountMinor: s.amountMinor, currency: s.currency, method: s.method, reference: s.reference, paidOn: s.paidOn.toISOString().slice(0, 10), note: s.note };
      } else if (manual) {
        payment = { ...manual, currency: r.currency };
        // A manual payment replaces anything the customer sent.
        await tx.paymentSubmission.updateMany({
          where: { requestId: r.id, status: "PENDING" },
          data: { status: "REJECTED", reviewedById: user.id, reviewedAt: new Date(), reviewNote: "Payment was recorded by the Super Admin instead." },
        });
      }
      if (payment) {
        await insertAudit(tx, {
          action: "payment_submission.verify",
          actorUserId: user.id,
          schoolId: r.schoolId,
          entityType: "request",
          entityId: r.id,
          details: { mode, amountMinor: payment.amountMinor, reference: payment.reference },
          ipAddress: ip,
        });
      }

      if (r.type === "NEW_SCHOOL") {
        if (!details) throw new WorkflowError("Enter the new school's details.");
        const done = await activateNewSchool(tx, r, { actorId: user.id, ip, details, payment, submissionId });
        for (const to of await recipientsFor(tx, r)) emails.push(activatedEmail(r, to, done.plan, done.endsOn, details.adminEmail, settings.platformName, base));
        return { ok: true, message: `${r.schoolName} is now active on ${done.plan.name}. The customer can set up their login from the status link.` };
      }
      const done = await activateUpgrade(tx, r, { actorId: user.id, ip, payment, submissionId, removeCustomQuota });
      for (const to of await recipientsFor(tx, r)) emails.push(activatedEmail(r, to, done.plan, done.endsOn, null, settings.platformName, base));
      return { ok: true, message: `${r.schoolName} is now on ${done.plan.name}, from today until ${done.endsOn}. All existing data is unchanged.` };
    });
    return finish(result, emails);
  } catch (error) {
    return failure(error, values);
  }
}

/** The customer's payment details could not be verified: they may send them again. */
export async function rejectPayment(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSuperAdmin();
  const submissionId = toId(formData.get("submissionId"));
  if (!submissionId) return { error: "Invalid request." };
  const values = readFields(formData, ["reason"] as const);
  const parsed = rejectSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const { reason } = parsed.data;
  const ip = await getClientIp();
  const settings = await getPlatformSettings();
  const emails: OutgoingEmail[] = [];

  try {
    const result = await platformDb(user, async (tx) => {
      const s = await tx.paymentSubmission.findUnique({ where: { id: submissionId }, select: { requestId: true } });
      if (!s) throw new WorkflowError("Payment not found.");
      const r = await lockRequest(tx, s.requestId);
      const n = await tx.paymentSubmission.updateMany({
        where: { id: submissionId, status: "PENDING" },
        data: { status: "REJECTED", reviewedById: user.id, reviewedAt: new Date(), reviewNote: reason },
      });
      if (n.count !== 1) throw new WorkflowError("This payment was already reviewed. Please reload the page.");
      if (r.status === "PAYMENT_SUBMITTED") {
        await tx.subscriptionRequest.update({ where: { id: r.id }, data: { status: "AWAITING_PAYMENT" } });
      }
      await insertAudit(tx, { action: "payment_submission.reject", actorUserId: user.id, schoolId: r.schoolId, entityType: "request", entityId: r.id, details: { submission: submissionId, reason }, ipAddress: ip });
      if (r.type === "UPGRADE" && r.schoolId) {
        await notifySchool(tx, r.schoolId, user.id, "We could not verify your payment", `Reason: ${reason} Please check the details and send them again from My plan.`, true);
      }
      for (const to of await recipientsFor(tx, r)) emails.push(paymentRejectedEmail(r, to, reason, settings.platformName));
      return { ok: true, message: "Payment rejected. The customer can send corrected details." };
    });
    return finish(result, emails);
  } catch (error) {
    return failure(error, values);
  }
}
