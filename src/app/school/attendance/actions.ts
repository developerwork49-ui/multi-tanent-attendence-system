"use server";

import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { insertAudit } from "@/lib/audit";
import { isDateOnly, todayInZone } from "@/lib/dates";
import { readMark, writeMark } from "@/lib/attendance-store";
import { PlanInactiveError, assertAttendanceAllowed } from "@/lib/plan-access";

export type SetResult = { ok: true } | { ok: false; error: string };

/**
 * Sets one student's attendance for one day by hand (register Edit mode):
 * "PRESENT", "ABSENT" or null (= no record). Future days are refused.
 * Works on any past day, also after the day was closed automatically -
 * this is how the office corrects an automatic absent. Closing days
 * itself is fully automatic (lib/finalize): there is no manual action.
 */
export async function setAttendance(studentId: number, date: string, status: "PRESENT" | "ABSENT" | null): Promise<SetResult> {
  const user = await requireSchoolAdmin();
  if (!Number.isSafeInteger(studentId) || studentId <= 0 || typeof date !== "string" || !isDateOnly(date)) {
    return { ok: false, error: "Invalid request." };
  }
  if (status !== null && status !== "PRESENT" && status !== "ABSENT") return { ok: false, error: "Invalid request." };
  if (date > todayInZone(user.school.timezone)) return { ok: false, error: "You can’t mark attendance for a future day." };

  const schoolId = user.school.id;
  try {
    return await schoolDb(user, async (tx) => {
      await assertAttendanceAllowed(tx, schoolId, "admin");
      // A student of another school is simply not found.
      const s = await tx.student.findFirst({ where: { id: studentId, schoolId }, select: { id: true } });
      if (!s) return { ok: false, error: "Student not found." } as const;
      const before = await readMark(tx, schoolId, studentId, date, { lock: true });
      if ((before?.status ?? null) === status) return { ok: true } as const;
      await writeMark(tx, schoolId, studentId, date, status === null ? null : { status, source: "MANUAL", markedAt: new Date(), markedById: user.id });
      await insertAudit(tx, {
        action: "attendance.update",
        schoolId,
        actorUserId: user.id,
        entityType: "attendance",
        entityId: `${studentId}:${date}`,
        details: { from: before?.status ?? null, to: status },
      });
      return { ok: true } as const;
    });
  } catch (error) {
    if (error instanceof PlanInactiveError) return { ok: false, error: error.message };
    throw error;
  }
}
