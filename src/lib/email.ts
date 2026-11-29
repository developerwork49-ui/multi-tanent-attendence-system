import "server-only";
import { headers } from "next/headers";
import { after } from "next/server";
import nodemailer, { type Transporter } from "nodemailer";
import { systemDb, type Tx } from "@/lib/db";
import { getPlatformSettings } from "@/lib/settings";

/*
 * Outgoing email.
 *
 * Every email is first written to the `email_outbox` table (so nothing is
 * ever lost), then delivered by SMTP right after the response is sent.
 * Delivery is switched on by environment variables (e.g. Gmail with an
 * App Password - see docs/deployment.md):
 *
 *   SMTP_USER   the sending mailbox, e.g. the platform's Gmail address
 *   SMTP_PASS   its App Password (never the normal Gmail password)
 *   SMTP_HOST   default smtp.gmail.com     SMTP_PORT  default 465 (TLS)
 *   EMAIL_FROM  optional display address  (default: SMTP_USER)
 *   EMAIL_REPLY_TO optional               (default: SMTP_USER)
 *
 * Without them, emails stay QUEUED and the Super Admin can read and send
 * them later under Emails. Failed sends are retried (max 5 attempts).
 * Emails are plain text and never contain passwords.
 */

const MAX_ATTEMPTS = 5;

/** True when SMTP delivery is configured. */
export function emailDeliveryConfigured(): boolean {
  return Boolean(process.env.SMTP_USER?.trim() && process.env.SMTP_PASS?.trim());
}

let transport: Transporter | null = null;
function smtp(): Transporter {
  const port = Number(process.env.SMTP_PORT ?? 465);
  transport ??= nodemailer.createTransport({
    host: process.env.SMTP_HOST?.trim() || "smtp.gmail.com",
    port,
    secure: port === 465,
    auth: { user: process.env.SMTP_USER!.trim(), pass: process.env.SMTP_PASS!.replace(/\s+/g, "") },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  return transport;
}

/**
 * Sends QUEUED (and earlier FAILED, under the attempt limit) emails: the
 * given ids, or the oldest waiting ones. Internal plumbing (system scope).
 * Returns how many were sent and how many failed.
 */
export async function deliverQueued(opts: { ids?: number[]; limit?: number } = {}): Promise<{ sent: number; failed: number; configured: boolean }> {
  if (!emailDeliveryConfigured()) return { sent: 0, failed: 0, configured: false };
  const rows = await systemDb((tx) =>
    tx.emailOutbox.findMany({
      where: { status: { in: ["QUEUED", "FAILED"] }, attempts: { lt: MAX_ATTEMPTS }, ...(opts.ids && { id: { in: opts.ids } }) },
      orderBy: { id: "asc" },
      take: opts.limit ?? 20,
    }),
  );
  const { platformName } = await getPlatformSettings();
  const user = process.env.SMTP_USER!.trim();
  const fromAddress = process.env.EMAIL_FROM?.trim() || user;
  let sent = 0;
  let failed = 0;
  for (const e of rows) {
    try {
      await smtp().sendMail({
        from: { name: platformName, address: fromAddress },
        replyTo: process.env.EMAIL_REPLY_TO?.trim() || user,
        to: e.toAddress,
        subject: e.subject,
        text: e.body,
      });
      await systemDb((tx) => tx.emailOutbox.update({ where: { id: e.id }, data: { status: "SENT", sentAt: new Date(), attempts: { increment: 1 }, lastError: null } }));
      sent++;
    } catch (error) {
      failed++;
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
      console.error("Email delivery failed", e.id, e.kind, message);
      await systemDb((tx) => tx.emailOutbox.update({ where: { id: e.id }, data: { status: "FAILED", attempts: { increment: 1 }, lastError: message } })).catch(() => {});
    }
  }
  return { sent, failed, configured: true };
}

export type OutgoingEmail = {
  to: string;
  subject: string;
  body: string;
  /** What triggered it, e.g. "request.received". */
  kind: string;
  requestId?: number;
  contactMessageId?: string;
};

/**
 * Queues emails. Internal plumbing (system scope): it runs after the
 * user's own action has already been saved, so a failure here is logged
 * and never undoes or blocks that action.
 */
export async function queueEmails(emails: OutgoingEmail[]): Promise<void> {
  const rows = emails
    .map((e) => ({ ...e, to: e.to.trim().toLowerCase() }))
    .filter((e) => e.to.includes("@"))
    .map((e) => ({
      toAddress: e.to.slice(0, 254),
      subject: e.subject.slice(0, 200),
      body: e.body.slice(0, 20000),
      kind: e.kind.slice(0, 60),
      requestId: e.requestId ?? null,
      contactMessageId: e.contactMessageId ?? null,
    }));
  if (rows.length === 0) return;
  let ids: number[] = [];
  try {
    ids = (await systemDb((tx) => tx.emailOutbox.createManyAndReturn({ data: rows, select: { id: true } }))).map((r) => r.id);
  } catch (error) {
    console.error("Queueing email failed", rows.map((r) => r.kind), error);
    return;
  }
  if (!emailDeliveryConfigured() || ids.length === 0) return;
  // Deliver after the response is sent, so a slow mail server never delays the user.
  const send = () => deliverQueued({ ids }).then(() => undefined, (e) => console.error("Email delivery failed", e));
  try {
    after(send);
  } catch {
    await send(); // outside a request (e.g. a script)
  }
}

/** Email addresses of all active Super Admins (who receive platform alerts). */
export async function superAdminAddresses(tx: Tx): Promise<string[]> {
  const admins = await tx.user.findMany({ where: { role: "SUPER_ADMIN", isActive: true }, select: { email: true } });
  return admins.map((a) => a.email);
}

/**
 * The website's own address for links inside emails. Uses APP_URL when set
 * (recommended in production), otherwise the address of the current request.
 */
export async function siteUrl(): Promise<string> {
  const fromEnv = process.env.APP_URL?.trim().replace(/\/+$/, "");
  if (fromEnv) return fromEnv;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}
