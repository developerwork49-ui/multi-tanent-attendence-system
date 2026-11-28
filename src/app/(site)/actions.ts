"use server";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { publicDb, systemDb } from "@/lib/db";
import { writeAudit } from "@/lib/audit";
import { invalid, readFields, type FormState } from "@/lib/form";
import { queueEmails, siteUrl, superAdminAddresses } from "@/lib/email";
import { getPublicPlan, formatPrice, periodWord, storageLabel, studentLimitLabel } from "@/lib/plans";
import { newStatusToken, requestRef } from "@/lib/requests";
import { getPlatformSettings } from "@/lib/settings";
import { CONTACT_FIELDS, HONEYPOT_FIELD, REQUEST_FIELDS, contactSchema, requestSchema } from "@/lib/validation/public";
import { Prisma } from "@/generated/prisma/client";
import { createSession, getClientIp } from "@/lib/auth/session";
import { hashPassword } from "@/lib/auth/password";
import { insertAudit } from "@/lib/audit";
import { dateOnlyToDb, todayInZone } from "@/lib/dates";
import { PLATFORM_TIME_ZONE } from "@/lib/platform";
import { readProof } from "@/lib/payment-proof";
import { hashStatusToken, isStatusToken, setupExpired } from "@/lib/requests";
import { paymentAdminAlert, paymentReceivedEmail } from "@/lib/request-workflow";
import { paidOnProblem, paymentSchema, setupPasswordSchema } from "@/lib/validation/requests";

/*
 * Public website actions. Anyone on the internet can call these, so:
 * - every input is validated on the server,
 * - writes run in the PUBLIC database scope (the database only accepts a
 *   brand-new request for an active plan, or a new contact message),
 * - a hidden honeypot field and per-IP / per-email limits slow down spam.
 * Emails are queued afterwards (internal plumbing); a failure there never
 * loses the customer's request.
 */

/** Max new requests / contact messages from one IP address per hour. */
const PER_IP_PER_HOUR = 5;
/** Max new requests for one email address per day. */
const PER_EMAIL_PER_DAY = 3;

const TOO_MANY = "Too many requests from your network. Please try again in an hour, or contact us directly.";

/** A new school asks for a plan from the public website. */
export async function submitRequest(_prev: FormState, formData: FormData): Promise<FormState> {
  const values = readFields(formData, REQUEST_FIELDS);
  if (String(formData.get(HONEYPOT_FIELD) ?? "") !== "") {
    // Almost certainly a bot: pretend it worked, save nothing.
    return { ok: true, message: "Thank you. Your request has been received." };
  }
  const parsed = requestSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const r = parsed.data;
  const ip = await getClientIp();

  const plan = await getPublicPlan(r.planId);
  if (!plan) {
    const msg = "This plan is no longer available. Please choose another plan.";
    return { error: msg, fieldErrors: { planId: [msg] }, values };
  }

  // Spam limits (internal bookkeeping: counts only, nothing is shown).
  const since = new Date(Date.now() - 3600_000);
  const day = new Date(Date.now() - 86_400_000);
  const [byIp, byEmail] = await systemDb((tx) =>
    Promise.all([
      ip ? tx.subscriptionRequest.count({ where: { ipAddress: ip, createdAt: { gte: since } } }) : 0,
      tx.subscriptionRequest.count({ where: { email: r.email, createdAt: { gte: day } } }),
    ]),
  );
  if (byIp >= PER_IP_PER_HOUR) return { error: TOO_MANY, values };
  if (byEmail >= PER_EMAIL_PER_DAY) {
    return { error: "We already received several requests for this email address today. We will be in touch soon.", values };
  }

  const { token, hash } = newStatusToken();
  let id: number;
  try {
    const created = await publicDb(
      (tx) =>
        tx.subscriptionRequest.create({
          data: {
            type: "NEW_SCHOOL",
            requestedPlanId: plan.id,
            schoolName: r.schoolName,
            contactName: r.contactName,
            email: r.email,
            phone: r.phone,
            city: r.city,
            expectedStudents: r.expectedStudents,
            message: r.message,
            statusTokenHash: hash,
            ipAddress: ip,
          },
          select: { id: true },
        }),
      { requestTokenHash: hash },
    );
    id = created.id;
  } catch (error) {
    console.error("submitRequest failed", error);
    return { error: "Something went wrong and your request was not saved. Please try again.", values };
  }

  await writeAudit({
    action: "request.create",
    entityType: "request",
    entityId: id,
    details: { plan: plan.name, school: r.schoolName },
    ipAddress: ip,
  });

  const [base, settings, admins] = await Promise.all([siteUrl(), getPlatformSettings(), systemDb(superAdminAddresses).catch(() => [])]);
  const ref = requestRef(id);
  const statusLink = `${base}/request/status/${token}`;
  const planLine = `${plan.name} — ${formatPrice(plan.priceMinor, plan.currency)} / ${periodWord(plan.billingPeriod)}, ${storageLabel(plan.storageLimitBytes)}, ${studentLimitLabel(plan.studentLimit).toLowerCase()}`;
  await queueEmails([
    {
      to: r.email,
      kind: "request.received",
      requestId: id,
      subject: `We received your request (${ref})`,
      body: [
        `Dear ${r.contactName},`,
        "",
        `Thank you for your interest in ${settings.platformName}. We have received your registration request for ${r.schoolName}.`,
        "",
        `Reference: ${ref}`,
        `Requested plan: ${planLine}`,
        "",
        "What happens next:",
        "1. We review your request.",
        "2. If it is approved, we send you payment instructions and the amount due.",
        "3. After your payment is verified, you receive access to your school portal.",
        "",
        "Submitting this request does not activate a subscription or charge you anything.",
        "",
        "You can check the status of your request at any time here (keep this link private):",
        statusLink,
        "",
        settings.platformName,
      ].join("\n"),
    },
    ...admins.map((to) => ({
      to,
      kind: "request.admin_alert",
      requestId: id,
      subject: `New school request: ${r.schoolName} (${ref})`,
      body: [
        "A new school registration request was submitted on the website.",
        "",
        `Reference: ${ref}`,
        `School: ${r.schoolName}${r.city ? `, ${r.city}` : ""}`,
        `Contact: ${r.contactName} · ${r.email} · ${r.phone}`,
        `Requested plan: ${planLine}`,
        r.expectedStudents ? `Expected students: ${r.expectedStudents}` : null,
        r.message ? `\nMessage:\n${r.message}` : null,
        "",
        `Review it in the Super Admin portal: ${base}/super-admin/requests/${id}`,
      ]
        .filter((l) => l !== null)
        .join("\n"),
    })),
  ]);

  redirect(`/request/status/${token}?new=1`);
}

/** A visitor sends a message through the contact form. */
export async function sendContactMessage(_prev: FormState, formData: FormData): Promise<FormState> {
  const values = readFields(formData, CONTACT_FIELDS);
  const thanks = "Thank you. Your message has been sent. We usually reply within one working day.";
  if (String(formData.get(HONEYPOT_FIELD) ?? "") !== "") return { ok: true, message: thanks };
  const parsed = contactSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const m = parsed.data;
  const ip = await getClientIp();

  if (ip) {
    const since = new Date(Date.now() - 3600_000);
    const recent = await systemDb((tx) => tx.contactMessage.count({ where: { ipAddress: ip, createdAt: { gte: since } } }));
    if (recent >= PER_IP_PER_HOUR) return { error: TOO_MANY, values };
  }

  // The public scope may add a message but never read one back, so the id
  // is created here and the row is inserted without reading it back.
  const id = randomUUID();
  try {
    await publicDb((tx) =>
      tx.contactMessage.createMany({
        data: [{ id, name: m.name, email: m.email, phone: m.phone, schoolName: m.schoolName, message: m.message, ipAddress: ip }],
      }),
    );
  } catch (error) {
    console.error("sendContactMessage failed", error);
    return { error: "Something went wrong and your message was not sent. Please try again.", values };
  }

  const [base, admins] = await Promise.all([siteUrl(), systemDb(superAdminAddresses).catch(() => [])]);
  await queueEmails(
    admins.map((to) => ({
      to,
      kind: "contact.admin_alert",
      contactMessageId: id,
      subject: `Website message from ${m.name}${m.schoolName ? ` (${m.schoolName})` : ""}`,
      body: [
        `From: ${m.name} · ${m.email}${m.phone ? ` · ${m.phone}` : ""}`,
        m.schoolName ? `School: ${m.schoolName}` : null,
        "",
        m.message,
        "",
        `Open the Super Admin portal: ${base}/super-admin/requests?tab=messages`,
      ]
        .filter((l) => l !== null)
        .join("\n"),
    })),
  );

  return { ok: true, message: thanks };
}

// ---------------------------------------------------------------------
//  After approval: payment details and account setup (status link)
// ---------------------------------------------------------------------

const PAYMENT_FIELDS = ["amount", "method", "reference", "paidOn", "payerName", "note"] as const;

/** The customer of an approved new-school request sends their payment details. */
export async function submitPayment(_prev: FormState, formData: FormData): Promise<FormState> {
  const token = String(formData.get("token") ?? "");
  if (!isStatusToken(token)) return { error: "This link is not valid." };
  const values = readFields(formData, PAYMENT_FIELDS);
  const parsed = paymentSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const p = parsed.data;
  const dateProblem = paidOnProblem(p.paidOn, todayInZone(PLATFORM_TIME_ZONE));
  if (dateProblem) return { error: dateProblem, fieldErrors: { paidOn: [dateProblem] }, values };
  const proof = await readProof(formData);
  if (!proof.ok) return { error: proof.error, fieldErrors: { proof: [proof.error] }, values };
  const ip = await getClientIp();

  if (ip) {
    const since = new Date(Date.now() - 3600_000);
    const recent = await systemDb((tx) => tx.paymentSubmission.count({ where: { ipAddress: ip, createdAt: { gte: since } } }));
    if (recent >= PER_IP_PER_HOUR) return { error: TOO_MANY, values };
  }

  const hash = hashStatusToken(token);
  let request: { id: number; type: "NEW_SCHOOL" | "UPGRADE"; contactName: string; schoolName: string; email: string; currency: string | null };
  try {
    const saved = await publicDb(
      async (tx) => {
        // The database shows this public request only its own request, and
        // only accepts a payment while that request is waiting for one.
        const r = await tx.subscriptionRequest.findFirst({
          where: { statusTokenHash: hash },
          select: { id: true, type: true, status: true, contactName: true, schoolName: true, email: true, currency: true },
        });
        if (!r) return "missing" as const;
        if (r.status === "PAYMENT_SUBMITTED") return "pending" as const;
        if (r.status !== "AWAITING_PAYMENT" || r.type !== "NEW_SCHOOL" || !r.currency) return "closed" as const;
        await tx.paymentSubmission.createMany({
          data: [
            {
              requestId: r.id,
              amountMinor: p.amount,
              currency: r.currency,
              method: p.method,
              reference: p.reference,
              paidOn: dateOnlyToDb(p.paidOn),
              payerName: p.payerName,
              note: p.note,
              proofContentType: proof.proof?.contentType ?? null,
              proofBytes: proof.proof?.data.length ?? null,
              proofData: proof.proof?.data ?? null,
              ipAddress: ip,
            },
          ],
        });
        return r;
      },
      { requestTokenHash: hash, timeout: 20_000 },
    );
    if (saved === "missing") return { error: "This link is not valid." };
    if (saved === "pending") return { error: "We already have payment details for this request and are verifying them." };
    if (saved === "closed") return { error: "This request is not waiting for a payment." };
    request = saved;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { error: "We already have payment details for this request and are verifying them." };
    }
    console.error("submitPayment failed", error);
    return { error: "Something went wrong and your payment details were not saved. Please try again.", values };
  }

  // Bookkeeping (internal): mark the request as "payment being verified".
  try {
    await systemDb(async (tx) => {
      await tx.subscriptionRequest.updateMany({ where: { id: request.id, status: "AWAITING_PAYMENT" }, data: { status: "PAYMENT_SUBMITTED" } });
      await insertAudit(tx, { action: "payment_submission.create", entityType: "request", entityId: request.id, details: { amountMinor: p.amount, reference: p.reference }, ipAddress: ip });
    });
  } catch (error) {
    console.error("submitPayment bookkeeping failed", request.id, error);
  }

  const [base, settings, admins] = await Promise.all([siteUrl(), getPlatformSettings(), systemDb(superAdminAddresses).catch(() => [])]);
  const currency = request.currency ?? "";
  await queueEmails([
    paymentReceivedEmail({ ...request }, request.email, p.amount, currency, p.method, p.reference, settings.platformName),
    ...admins.map((to) => paymentAdminAlert({ ...request }, to, p.amount, currency, p.reference, base)),
  ]);
  redirect(`/request/status/${token}?sent=1`);
}

/** The new school's admin chooses their password (once), then is signed in. */
export async function setupAccount(_prev: FormState, formData: FormData): Promise<FormState> {
  const token = String(formData.get("token") ?? "");
  if (!isStatusToken(token)) return { error: "This link is not valid." };
  const parsed = setupPasswordSchema.safeParse({ password: String(formData.get("password") ?? ""), confirm: String(formData.get("confirm") ?? "") });
  if (!parsed.success) return invalid(parsed.error);
  const hash = hashStatusToken(token);
  const ip = await getClientIp();

  const r = await publicDb(
    (tx) =>
      tx.subscriptionRequest.findFirst({
        where: { statusTokenHash: hash },
        select: { id: true, type: true, status: true, adminUserId: true, schoolId: true, activatedAt: true, setupCompletedAt: true },
      }),
    { requestTokenHash: hash },
  );
  if (!r || r.type !== "NEW_SCHOOL" || r.status !== "COMPLETED" || !r.adminUserId || !r.activatedAt) return { error: "This link is not valid." };
  if (r.setupCompletedAt) return { error: "Your login has already been set up. Please sign in." };
  if (setupExpired(r.activatedAt)) {
    return { error: "This setup link has expired. Please contact us and we will reset your password." };
  }

  const passwordHash = await hashPassword(parsed.data.password);
  const adminUserId = r.adminUserId;
  // Internal: the token above proved who this is; set the password exactly once.
  const ok = await systemDb(async (tx) => {
    const n = await tx.subscriptionRequest.updateMany({ where: { id: r.id, setupCompletedAt: null }, data: { setupCompletedAt: new Date() } });
    if (n.count !== 1) return false;
    await tx.user.update({ where: { id: adminUserId }, data: { passwordHash, passwordChangedAt: new Date(), failedLoginCount: 0, lockedUntil: null } });
    await insertAudit(tx, { action: "user.account_setup", schoolId: r.schoolId, actorUserId: adminUserId, entityType: "user", entityId: adminUserId, ipAddress: ip });
    return true;
  });
  if (!ok) return { error: "Your login has already been set up. Please sign in." };
  await createSession(adminUserId);
  redirect("/school");
}
