import "server-only";
import { headers } from "next/headers";
import { systemDb, type Tx } from "@/lib/db";

/*
 * Outgoing email.
 *
 * Every email is first written to the `email_outbox` table. No email
 * service is connected yet, so messages stay QUEUED there and the Super
 * Admin can read them under Emails. When a service (e.g. Resend) is added,
 * a sender will deliver QUEUED rows and mark them SENT or FAILED - nothing
 * that queues email needs to change.
 *
 * Emails are plain text and never contain passwords.
 */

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
  try {
    await systemDb((tx) => tx.emailOutbox.createMany({ data: rows }));
  } catch (error) {
    console.error("Queueing email failed", rows.map((r) => r.kind), error);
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
