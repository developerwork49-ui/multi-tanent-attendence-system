"use server";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { publicDb, systemDb } from "@/lib/db";
import { getClientIp } from "@/lib/auth/session";
import { writeAudit } from "@/lib/audit";
import { invalid, readFields, type FormState } from "@/lib/form";
import { queueEmails, siteUrl, superAdminAddresses } from "@/lib/email";
import { getPublicPlan, formatPrice, periodWord, storageLabel, studentLimitLabel } from "@/lib/plans";
import { newStatusToken, requestRef } from "@/lib/requests";
import { getPlatformSettings } from "@/lib/settings";
import { CONTACT_FIELDS, HONEYPOT_FIELD, REQUEST_FIELDS, contactSchema, requestSchema } from "@/lib/validation/public";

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
