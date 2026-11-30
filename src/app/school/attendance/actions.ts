"use server";

import { refresh } from "next/cache";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { insertAudit } from "@/lib/audit";
import { isDateOnly, todayInZone } from "@/lib/dates";
import { toId, type FormState } from "@/lib/form";
import { finalizeDay, reopenDay } from "@/lib/finalize";
import { markUnmarkedAbsent, readMark, writeMark } from "@/lib/attendance-store";
import { PlanInactiveError, assertAttendanceAllowed } from "@/lib/plan-access";

export type SetResult = { ok: true } | { ok: false; error: string };

/**
 * Sets one student's attendance for one day by hand:
 * "PRESENT", "ABSENT" or null (= no record). Future days are refused.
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

/**
 * Marks every active student WITHOUT a record that day as absent
 * (optionally one class only). These are "not scanned" absents (AUTO):
 * a scan made inside the window that an offline counter sends later
 * still turns them into Present.
 */
export async function markRestAbsent(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const date = String(formData.get("date") ?? "");
  const classId = formData.get("classId") ? toId(formData.get("classId")) : null;
  if (!isDateOnly(date)) return { error: "Invalid date." };
  if (date > todayInZone(user.school.timezone)) return { error: "You can’t mark a future day." };

  let count: number;
  try {
    count = await schoolDb(user, async (tx) => {
      await assertAttendanceAllowed(tx, user.school.id, "admin");
      const n = await markUnmarkedAbsent(tx, { schoolId: user.school.id, date, byUserId: user.id, classId });
      if (n > 0) {
        await insertAudit(tx, {
          action: "attendance.mark_rest_absent",
          schoolId: user.school.id,
          actorUserId: user.id,
          entityType: "attendance",
          entityId: date,
          details: { count: n, classId },
        });
      }
      return n;
    });
  } catch (error) {
    if (error instanceof PlanInactiveError) return { error: error.message };
    throw error;
  }
  refresh();
  return { ok: true, message: count ? `${count} student${count === 1 ? "" : "s"} marked absent.` : "Everyone already has a mark for that day." };
}

const DAY_REFUSED: Record<string, string> = {
  open: "Attendance for that day is still open. It can be closed after the window and grace period end.",
  finalized: "That day is already closed.",
  "not-school-day": "That is not a school day in your attendance settings.",
  reopened: "That day was reopened.",
  "not-taken": "No one was marked present that day.",
  waiting: "Some counter computers have not sent their scans yet.",
};

/**
 * Closes a day now: everyone without a mark becomes absent (AUTO). An
 * admin may close it even while counter computers still have scans to
 * send - those scans still count when they arrive, if made in time.
 */
export async function closeDay(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const date = String(formData.get("date") ?? "");
  if (!isDateOnly(date)) return { error: "Invalid date." };
  if (date > todayInZone(user.school.timezone)) return { error: "You can’t close a future day." };
  let r: Awaited<ReturnType<typeof finalizeDay>>;
  try {
    r = await schoolDb(user, async (tx) => {
      await assertAttendanceAllowed(tx, user.school.id, "admin");
      return finalizeDay(tx, { schoolId: user.school.id, tz: user.school.timezone, date, byUserId: user.id, force: true });
    });
  } catch (error) {
    if (error instanceof PlanInactiveError) return { error: error.message };
    throw error;
  }
  refresh();
  if (!r.ok) return { error: DAY_REFUSED[r.reason] ?? "The day could not be closed." };
  return { ok: true, message: `Day closed. ${r.absent} student${r.absent === 1 ? "" : "s"} marked absent.` };
}

/** Undoes closing a day: removes its automatic absents (manual marks and scans stay). */
export async function reopenDayAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const date = String(formData.get("date") ?? "");
  if (!isDateOnly(date)) return { error: "Invalid date." };
  let r: Awaited<ReturnType<typeof reopenDay>>;
  try {
    r = await schoolDb(user, async (tx) => {
      await assertAttendanceAllowed(tx, user.school.id, "admin");
      return reopenDay(tx, { schoolId: user.school.id, date, byUserId: user.id });
    });
  } catch (error) {
    if (error instanceof PlanInactiveError) return { error: error.message };
    throw error;
  }
  refresh();
  if (!r.ok) return { error: "That day is not closed." };
  return { ok: true, message: `Day reopened. ${r.removed} automatic absent mark${r.removed === 1 ? "" : "s"} removed.` };
}
