"use server";

import { refresh } from "next/cache";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb } from "@/lib/db";
import { insertAudit } from "@/lib/audit";
import { takeSnapshot } from "@/lib/db-monitor";
import type { FormState } from "@/lib/form";

/** Measures the database now and keeps the result in the growth history. */
export async function takeSnapshotNow(): Promise<FormState> {
  const user = await requireSuperAdmin();
  await platformDb(user, (tx) => takeSnapshot(tx));
  refresh();
  return { ok: true, message: "Measured." };
}

/** The storage limit of the database hosting plan, in MB (empty = unknown). */
export async function saveDbLimit(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSuperAdmin();
  const raw = String(formData.get("limitMb") ?? "").trim();
  let bytes: bigint | null = null;
  if (raw) {
    if (!/^\d{1,7}(\.\d{1,2})?$/.test(raw) || Number(raw) <= 0) return { error: "Enter the limit in MB, e.g. 512 (or leave it empty).", values: { limitMb: raw } };
    bytes = BigInt(Math.round(Number(raw) * 1024 * 1024));
  }
  await platformDb(user, async (tx) => {
    await tx.platformSettings.upsert({ where: { id: 1 }, update: { dbLimitBytes: bytes }, create: { id: 1, dbLimitBytes: bytes } });
    await insertAudit(tx, { action: "platform.db_limit", actorUserId: user.id, entityType: "platform_settings", entityId: 1, details: { limitMb: raw || null } });
  });
  refresh();
  return { ok: true, message: bytes ? "Limit saved." : "Limit removed." };
}
