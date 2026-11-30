import "server-only";
import { randomBytes } from "node:crypto";
import type { PaymentMethod, Plan, SubscriptionRequest } from "@/generated/prisma/client";
import type { Tx } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { insertAudit } from "@/lib/audit";
import { PAYMENT_METHOD_LABEL, isCurrent } from "@/lib/billing";
import { dateOnlyToDb } from "@/lib/dates";
import { formatPrice, periodWord, storageLabel, studentLimitLabel } from "@/lib/plans";
import { requestRef } from "@/lib/requests";
import { startSubscription } from "@/lib/subscriptions";
import type { OutgoingEmail } from "@/lib/email";

/*
 * Request workflow: approval -> payment -> verification -> activation.
 *
 * Every step runs inside ONE platform transaction, so a step either
 * happens completely or not at all. The request row is locked first
 * (SELECT ... FOR UPDATE), so two admins clicking at the same moment
 * cannot both activate the same request.
 */

export class WorkflowError extends Error {
  constructor(
    message: string,
    public field?: string,
  ) {
    super(message);
  }
}

/** Locks the request row for the rest of the transaction and returns it. */
export async function lockRequest(tx: Tx, id: number) {
  await tx.$queryRaw`SELECT id FROM subscription_requests WHERE id = ${id} FOR UPDATE`;
  const r = await tx.subscriptionRequest.findUnique({ where: { id }, include: { approvedPlan: true, requestedPlan: true } });
  if (!r) throw new WorkflowError("Request not found.");
  return r;
}

/** One line describing a plan: "Standard — PKR 12,000 / month, 1 GB storage, up to 600 students". */
export function planLine(p: Pick<Plan, "name" | "priceMinor" | "currency" | "billingPeriod" | "storageLimitBytes" | "studentLimit">) {
  return `${p.name} — ${formatPrice(p.priceMinor, p.currency)} / ${periodWord(p.billingPeriod)}, ${storageLabel(p.storageLimitBytes)}, ${studentLimitLabel(p.studentLimit).toLowerCase()}`;
}

/** Who hears about a request: the requester, plus a school's active admins for upgrades. */
export async function recipientsFor(tx: Tx, r: Pick<SubscriptionRequest, "email" | "schoolId" | "type">): Promise<string[]> {
  const out = new Set([r.email]);
  if (r.type === "UPGRADE" && r.schoolId) {
    const admins = await tx.user.findMany({ where: { schoolId: r.schoolId, role: "SCHOOL_ADMIN", isActive: true }, select: { email: true } });
    admins.forEach((a) => out.add(a.email));
  }
  return [...out];
}

/** In-app message for a school (upgrade requests are followed in the School Admin portal). */
export async function notifySchool(tx: Tx, schoolId: number, actorId: number, title: string, body: string, important = false) {
  await tx.notification.create({ data: { schoolId, title, body, tone: important ? "IMPORTANT" : "INFO", createdById: actorId } });
}

/** Where the customer continues: the private status link (new schools) or the portal (upgrades). */
export function whereToContinue(type: SubscriptionRequest["type"]): string {
  return type === "UPGRADE"
    ? "Open My plan in your School Admin portal to see the details."
    : "Open your private status link (it is in our first email about this request) to see the details.";
}

export type PaymentInput = {
  amountMinor: number;
  currency: string;
  method: PaymentMethod;
  reference: string;
  paidOn: string;
  note?: string | null;
};

/**
 * Records the verified payment in the payments ledger and, if it came from
 * a customer submission, marks that submission APPROVED.
 */
async function recordVerifiedPayment(
  tx: Tx,
  opts: { schoolId: number; subscriptionId: number; actorId: number; requestId: number; payment: PaymentInput; submissionId: number | null },
) {
  const payment = await tx.payment.create({
    data: {
      schoolId: opts.schoolId,
      subscriptionId: opts.subscriptionId,
      amountMinor: opts.payment.amountMinor,
      currency: opts.payment.currency,
      method: opts.payment.method,
      reference: opts.payment.reference,
      paidOn: dateOnlyToDb(opts.payment.paidOn),
      notes: `Verified for ${requestRef(opts.requestId)}${opts.payment.note ? ` · ${opts.payment.note}` : ""}`.slice(0, 1000),
      recordedById: opts.actorId,
    },
  });
  if (opts.submissionId) {
    const n = await tx.paymentSubmission.updateMany({
      where: { id: opts.submissionId, requestId: opts.requestId, status: "PENDING" },
      data: { status: "APPROVED", reviewedById: opts.actorId, reviewedAt: new Date(), paymentId: payment.id },
    });
    if (n.count !== 1) throw new WorkflowError("This payment was already reviewed. Please reload the page.");
  }
  return payment;
}

export type NewSchoolDetails = { slug: string; timezone: string; adminName: string; adminEmail: string };

/**
 * Completes a NEW_SCHOOL request: creates the school, its first School
 * Admin (with a random password nobody knows - the customer chooses their
 * own through the private status link), the subscription and the payment.
 */
export async function activateNewSchool(
  tx: Tx,
  r: Awaited<ReturnType<typeof lockRequest>>,
  opts: { actorId: number; ip: string | null; details: NewSchoolDetails; payment: PaymentInput | null; submissionId: number | null },
) {
  const plan = r.approvedPlan;
  if (!plan || r.amountDueMinor === null || !r.currency) throw new WorkflowError("This request has not been approved yet.");
  const d = opts.details;
  if (await tx.school.findUnique({ where: { slug: d.slug }, select: { id: true } })) {
    throw new WorkflowError("This web name is already used by another school.", "slug");
  }
  if (await tx.user.findUnique({ where: { email: d.adminEmail }, select: { id: true } })) {
    throw new WorkflowError("A user with this email already exists. Use a different admin email.", "adminEmail");
  }

  const school = await tx.school.create({
    data: {
      name: r.schoolName,
      slug: d.slug,
      timezone: d.timezone,
      contactEmail: r.email,
      contactPhone: r.phone,
      address: r.city,
    },
  });
  const admin = await tx.user.create({
    data: {
      role: "SCHOOL_ADMIN",
      schoolId: school.id,
      email: d.adminEmail,
      fullName: d.adminName,
      // Unusable random password until the customer sets their own.
      passwordHash: await hashPassword(randomBytes(32).toString("base64url")),
    },
  });
  const { subscription, endsOn } = await startSubscription(tx, {
    schoolId: school.id,
    timezone: d.timezone,
    plan,
    priceMinor: r.amountDueMinor,
    currency: r.currency,
    notes: `Activated from ${requestRef(r.id)}`,
  });
  const payment = opts.payment
    ? await recordVerifiedPayment(tx, { schoolId: school.id, subscriptionId: subscription.id, actorId: opts.actorId, requestId: r.id, payment: opts.payment, submissionId: opts.submissionId })
    : null;

  await tx.subscriptionRequest.update({
    where: { id: r.id },
    data: { status: "COMPLETED", schoolId: school.id, adminUserId: admin.id, subscriptionId: subscription.id, activatedAt: new Date() },
  });

  const audit = { actorUserId: opts.actorId, schoolId: school.id, ipAddress: opts.ip };
  await insertAudit(tx, { ...audit, action: "school.create", entityType: "school", entityId: school.id, details: { name: r.schoolName, slug: d.slug, fromRequest: r.id } });
  await insertAudit(tx, { ...audit, action: "user.create_school_admin", entityType: "user", entityId: admin.id, details: { email: d.adminEmail } });
  await insertAudit(tx, { ...audit, action: "subscription.create", entityType: "subscription", entityId: subscription.id, details: { plan: plan.name, endsOn } });
  if (payment) await insertAudit(tx, { ...audit, action: "payment.verify", entityType: "payment", entityId: payment.id, details: { request: r.id, amountMinor: payment.amountMinor } });
  await insertAudit(tx, { ...audit, action: "request.complete", entityType: "request", entityId: r.id, details: { school: school.id } });

  return { school, admin, subscription, endsOn, plan };
}

/**
 * Completes an UPGRADE request: the school's current subscription is
 * replaced by one on the approved plan. Students, attendance and photos
 * are never touched; only the limits change.
 */
export async function activateUpgrade(
  tx: Tx,
  r: Awaited<ReturnType<typeof lockRequest>>,
  opts: { actorId: number; ip: string | null; payment: PaymentInput | null; submissionId: number | null; removeCustomQuota: boolean },
) {
  const plan = r.approvedPlan;
  if (!plan || r.amountDueMinor === null || !r.currency) throw new WorkflowError("This request has not been approved yet.");
  if (!r.schoolId) throw new WorkflowError("This request has no school.");
  const school = await tx.school.findUnique({ where: { id: r.schoolId }, select: { id: true, timezone: true, status: true, storageQuotaOverrideBytes: true } });
  if (!school) throw new WorkflowError("School not found.");

  // Renewal = the same plan the school is on now (only changes the wording).
  // Either way the old subscription ends now and the new one runs from now
  // for one billing period: no days or dates are carried over.
  const current = (
    await tx.subscription.findMany({
      where: { schoolId: school.id, status: { in: ["ACTIVE", "TRIAL"] } },
      select: { planId: true, status: true, startsAt: true, endsAt: true },
    })
  ).find((s) => isCurrent(s));
  const renewal = current?.planId === plan.id;
  const { subscription, closed, endsOn } = await startSubscription(tx, {
    schoolId: school.id,
    timezone: school.timezone,
    plan,
    priceMinor: r.amountDueMinor,
    currency: r.currency,
    notes: `${renewal ? "Renewal" : "Plan change"} from ${requestRef(r.id)}`,
  });
  if (opts.removeCustomQuota && school.storageQuotaOverrideBytes !== null) {
    await tx.school.update({ where: { id: school.id }, data: { storageQuotaOverrideBytes: null } });
  }
  const payment = opts.payment
    ? await recordVerifiedPayment(tx, { schoolId: school.id, subscriptionId: subscription.id, actorId: opts.actorId, requestId: r.id, payment: opts.payment, submissionId: opts.submissionId })
    : null;

  await tx.subscriptionRequest.update({
    where: { id: r.id },
    data: { status: "COMPLETED", subscriptionId: subscription.id, activatedAt: new Date() },
  });

  const audit = { actorUserId: opts.actorId, schoolId: school.id, ipAddress: opts.ip };
  await insertAudit(tx, { ...audit, action: "subscription.create", entityType: "subscription", entityId: subscription.id, details: { plan: plan.name, endsOn, replaced: closed, fromRequest: r.id, renewal } });
  if (payment) await insertAudit(tx, { ...audit, action: "payment.verify", entityType: "payment", entityId: payment.id, details: { request: r.id, amountMinor: payment.amountMinor } });
  await insertAudit(tx, { ...audit, action: "request.complete", entityType: "request", entityId: r.id });
  await notifySchool(
    tx,
    school.id,
    opts.actorId,
    renewal ? `Your ${plan.name} subscription is renewed` : `Your plan is now ${plan.name}`,
    renewal
      ? `Your renewal (${requestRef(r.id)}) is complete. Your new period runs from today until ${endsOn}. Attendance and adding students work as normal.`
      : `Your plan change (${requestRef(r.id)}) is complete. It runs from today until ${endsOn}. New limits: ${storageLabel(plan.storageLimitBytes)}, ${studentLimitLabel(plan.studentLimit).toLowerCase()}. All your existing data is unchanged.`,
  );

  return { subscription, endsOn, plan };
}

// ---------------------------------------------------------------------
//  Emails (plain text, never passwords or private links)
// ---------------------------------------------------------------------

type EmailRequest = Pick<SubscriptionRequest, "id" | "type" | "contactName" | "schoolName">;

export function approvedEmail(
  r: EmailRequest,
  to: string,
  plan: Plan,
  amountMinor: number,
  currency: string,
  instructions: string | null,
  changedPlan: boolean,
  platformName: string,
): OutgoingEmail {
  const ref = requestRef(r.id);
  return {
    to,
    kind: "request.approved",
    requestId: r.id,
    subject: `Your request ${ref} has been approved`,
    body: [
      `Dear ${r.contactName},`,
      "",
      `Good news: your request for ${r.schoolName} (${ref}) has been approved.`,
      "",
      `Approved plan: ${planLine(plan)}${changedPlan ? " (this differs from the plan you requested)" : ""}`,
      `Amount due: ${formatPrice(amountMinor, currency)}`,
      "",
      amountMinor > 0 ? "How to pay:" : "No payment is needed. We will activate your plan shortly.",
      amountMinor > 0 ? (instructions ?? "We will contact you with the payment details.") : null,
      amountMinor > 0 ? "" : null,
      amountMinor > 0 ? `After paying, send us the payment reference (and a receipt if you have one). ${whereToContinue(r.type)}` : null,
      "",
      "Nothing is activated until the payment has been verified.",
      "",
      platformName,
    ]
      .filter((l) => l !== null)
      .join("\n"),
  };
}

export function rejectedEmail(r: EmailRequest, to: string, reason: string, platformName: string): OutgoingEmail {
  return {
    to,
    kind: "request.rejected",
    requestId: r.id,
    subject: `Update on your request ${requestRef(r.id)}`,
    body: [
      `Dear ${r.contactName},`,
      "",
      `Unfortunately we could not approve your request for ${r.schoolName} (${requestRef(r.id)}).`,
      "",
      `Reason: ${reason}`,
      "",
      "Nothing has been charged. Please contact us if you have any questions.",
      "",
      platformName,
    ].join("\n"),
  };
}

export function paymentReceivedEmail(r: EmailRequest, to: string, amountMinor: number, currency: string, method: PaymentMethod, reference: string, platformName: string): OutgoingEmail {
  return {
    to,
    kind: "payment.received",
    requestId: r.id,
    subject: `We received your payment details (${requestRef(r.id)})`,
    body: [
      `Dear ${r.contactName},`,
      "",
      `Thank you. We received your payment details for ${r.schoolName} (${requestRef(r.id)}):`,
      `${formatPrice(amountMinor, currency)} by ${PAYMENT_METHOD_LABEL[method].toLowerCase()}, reference ${reference}.`,
      "",
      "We are now verifying the payment. This is NOT yet a confirmation: we will let you know as soon as it has been verified.",
      "",
      platformName,
    ].join("\n"),
  };
}

export function paymentAdminAlert(r: EmailRequest, to: string, amountMinor: number, currency: string, reference: string, base: string): OutgoingEmail {
  return {
    to,
    kind: "payment.admin_alert",
    requestId: r.id,
    subject: `Payment to verify: ${r.schoolName} (${requestRef(r.id)})`,
    body: [
      `${r.schoolName} sent payment details for ${requestRef(r.id)}: ${formatPrice(amountMinor, currency)}, reference ${reference}.`,
      "",
      `Verify it in the Super Admin portal: ${base}/super-admin/requests/${r.id}`,
    ].join("\n"),
  };
}

export function paymentRejectedEmail(r: EmailRequest, to: string, reason: string, platformName: string): OutgoingEmail {
  return {
    to,
    kind: "payment.rejected",
    requestId: r.id,
    subject: `We could not verify your payment (${requestRef(r.id)})`,
    body: [
      `Dear ${r.contactName},`,
      "",
      `We could not verify the payment details you sent for ${r.schoolName} (${requestRef(r.id)}).`,
      "",
      `Reason: ${reason}`,
      "",
      `Please check the details and send them again. ${whereToContinue(r.type)}`,
      "",
      platformName,
    ].join("\n"),
  };
}

export function activatedEmail(r: EmailRequest, to: string, plan: Plan, endsOn: string, adminEmail: string | null, platformName: string, base: string): OutgoingEmail {
  const ref = requestRef(r.id);
  return {
    to,
    kind: r.type === "UPGRADE" ? "upgrade.completed" : "school.activated",
    requestId: r.id,
    subject: `Your payment has been approved (${ref})`,
    body: [
      `Dear ${r.contactName},`,
      "",
      "Your payment has been approved. Please log in to take the next step.",
      "",
      `Log in: ${base}/login`,
      r.type === "UPGRADE" ? null : `Your sign-in email is ${adminEmail}.`,
      r.type === "UPGRADE"
        ? null
        : `First time? Choose your password first: open your private status link (it is in our first email about ${ref}) and click "Set up your login".`,
      "",
      r.type === "UPGRADE"
        ? `${r.schoolName} is now on ${planLine(plan)}. All your existing students and attendance are unchanged.`
        : `${r.schoolName} is now active on ${planLine(plan)}.`,
      `The subscription runs until ${endsOn}.`,
      "",
      platformName,
    ]
      .filter((l) => l !== null)
      .join("\n"),
  };
}
