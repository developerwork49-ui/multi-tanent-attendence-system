"use server";

import { refresh } from "next/cache";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb } from "@/lib/db";
import { insertAudit } from "@/lib/audit";
import { createDemoSchool, DEMO_STUDENT_CHOICES, removeDemoData, type DemoLogins } from "@/lib/demo";
import { getPlatformSettings } from "@/lib/settings";

export type DemoState = { ok?: boolean; error?: string; message?: string; logins?: DemoLogins } | undefined;

/** Creates a demo school and returns its logins ONCE (passwords are stored only as hashes). */
export async function createDemo(_prev: DemoState, formData: FormData): Promise<DemoState> {
  const user = await requireSuperAdmin();
  const students = Number(formData.get("students"));
  if (!DEMO_STUDENT_CHOICES.includes(students as (typeof DEMO_STUDENT_CHOICES)[number])) return { error: "Choose how many students." };
  const { defaultTimezone } = await getPlatformSettings();
  try {
    const logins = await platformDb(
      user,
      async (tx) => {
        const l = await createDemoSchool(tx, { students, timezone: defaultTimezone });
        await insertAudit(tx, { action: "demo.create", schoolId: l.schoolId, actorUserId: user.id, entityType: "school", entityId: l.schoolId, details: { students } });
        return l;
      },
      { timeout: 120_000 },
    );
    refresh();
    return { ok: true, message: `${logins.name} created with ${students} students.`, logins };
  } catch (error) {
    console.error("createDemo failed", error);
    return { error: "The demo school could not be created. Nothing was saved." };
  }
}

/** Removes every demo school and everything it owns. */
export async function removeDemo(): Promise<DemoState> {
  const user = await requireSuperAdmin();
  const r = await platformDb(
    user,
    async (tx) => {
      const out = await removeDemoData(tx);
      await insertAudit(tx, { action: "demo.remove", actorUserId: user.id, details: { schools: out.schools } });
      return out;
    },
    { timeout: 120_000 },
  );
  refresh();
  return { ok: true, message: r.schools ? `Removed ${r.schools} demo school${r.schools === 1 ? "" : "s"} and all their data.` : "There was no demo data." };
}
