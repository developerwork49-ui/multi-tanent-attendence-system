import "server-only";
import type { Tx } from "@/lib/db";
import { DEFAULT_SCHEDULE, type Schedule } from "@/lib/attendance-window";

/** The school's attendance schedule (defaults when nothing is saved yet). Works in school and platform scope. */
export async function getSchedule(tx: Tx, schoolId: number): Promise<Schedule> {
  const s = await tx.schoolSettings.findUnique({
    where: { schoolId },
    select: { attendanceStartMinute: true, attendanceEndMinute: true, graceMinutes: true, workingDays: true },
  });
  if (!s) return DEFAULT_SCHEDULE;
  return { startMinute: s.attendanceStartMinute, endMinute: s.attendanceEndMinute, graceMinutes: s.graceMinutes, workingDays: s.workingDays };
}
