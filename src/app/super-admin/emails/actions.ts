"use server";

import { refresh } from "next/cache";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { deliverQueued } from "@/lib/email";
import type { FormState } from "@/lib/form";

/** Sends emails that are still waiting (or failed earlier) now. */
export async function sendWaitingEmails(): Promise<FormState> {
  await requireSuperAdmin();
  const r = await deliverQueued({ limit: 50 });
  refresh();
  if (!r.configured) return { error: "Email sending is not set up yet (SMTP_USER and SMTP_PASS in Vercel)." };
  if (r.sent + r.failed === 0) return { ok: true, message: "Nothing waiting." };
  return r.failed ? { error: `${r.sent} sent, ${r.failed} failed. See the error on each message.` } : { ok: true, message: `${r.sent} sent.` };
}
