"use server";

import { refresh } from "next/cache";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb } from "@/lib/db";
import { measureAllSchools } from "@/lib/storage";
import type { FormState } from "@/lib/form";

/** Re-measures every school's storage and saves the numbers. */
export async function recalculateAllStorage(): Promise<FormState> {
  const user = await requireSuperAdmin();
  const count = await platformDb(
    user,
    async (tx) => {
      const all = await measureAllSchools(tx);
      for (const [id, usage] of all) {
        await tx.school.update({
          where: { id },
          data: { storageUsedBytes: BigInt(usage.total), storageCalculatedAt: new Date() },
        });
      }
      return all.size;
    },
    { timeout: 120_000 },
  );
  refresh();
  return { ok: true, message: `Measured ${count} school${count === 1 ? "" : "s"}.` };
}
