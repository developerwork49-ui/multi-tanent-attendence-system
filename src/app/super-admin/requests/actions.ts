"use server";

import { refresh } from "next/cache";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb } from "@/lib/db";
import { insertAudit } from "@/lib/audit";
import { getClientIp } from "@/lib/auth/session";
import type { FormState } from "@/lib/form";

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
