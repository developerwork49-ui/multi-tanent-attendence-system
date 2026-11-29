import "server-only";
import type { Tx } from "@/lib/db";
import { dateOnlyToDb, timeInZone, todayInZone } from "@/lib/dates";
import { windowState } from "@/lib/attendance-window";
import { getSchedule } from "@/lib/school-settings";
import type { ScanResult } from "@/lib/scan-types";

/*
 * Marking a student present on arrival (card scan, or "mark present" at
 * the counter). Shared by the School Admin scanner and the Counter Portal
 * so both follow exactly the same rules:
 *
 * - the school's attendance window (refused before the start, after
 *   end + grace, and on non-school days),
 * - one attendance per student per day (the database key makes a second
 *   arrival a harmless "already marked", even at the same moment),
 * - an arrival turns an earlier ABSENT mark into PRESENT.
 *
 * Runs inside the caller's scope (school admin or counter): Row-Level
 * Security limits every lookup to that school.
 */
export async function markArrival(
  tx: Tx,
  opts: {
    schoolId: number;
    timezone: string;
    /** Find the student by QR token or by id. */
    by: { qrToken: string } | { studentId: number };
    source: "QR_SCAN" | "MANUAL";
    markedById: number | null;
    /** When the student arrived (defaults to now). */
    at?: Date;
  },
): Promise<ScanResult> {
  const at = opts.at ?? new Date();
  const w = windowState(await getSchedule(tx, opts.schoolId), opts.timezone, at);
  if (w.kind === "before") return { kind: "early", message: `Attendance opens at ${w.opensAt}.` };
  if (w.kind === "closed") return { kind: "closed", message: `Attendance for today closed at ${w.closedAt}. The office can mark late arrivals in the register.` };
  if (w.kind === "dayoff") return { kind: "dayoff", message: "Today is not a school day in your attendance settings." };

  const s = await tx.student.findUnique({
    where: "qrToken" in opts.by ? { qrToken: opts.by.qrToken } : { id: opts.by.studentId },
    select: { id: true, fullName: true, studentCode: true, status: true, photoKey: true, classGroup: { select: { name: true } } },
  });
  if (!s) return { kind: "unknown" };
  const student = { id: s.id, fullName: s.fullName, studentCode: s.studentCode, photoKey: s.photoKey, className: s.classGroup?.name ?? null };
  if (s.status !== "ACTIVE") return { kind: "inactive", student };

  const date = dateOnlyToDb(todayInZone(opts.timezone, at));
  const inserted = await tx.$queryRaw<{ marked_at: Date }[]>`
    INSERT INTO attendance (student_id, date, school_id, status, source, marked_at, marked_by_id)
    VALUES (${s.id}, ${date}::date, ${opts.schoolId}, 'PRESENT'::attendance_status, ${opts.source}::attendance_source, ${at}, ${opts.markedById})
    ON CONFLICT (student_id, date) DO NOTHING
    RETURNING marked_at`;
  if (inserted.length) return { kind: "ok", student, time: timeInZone(inserted[0].marked_at, opts.timezone) };

  const existing = await tx.attendance.findUniqueOrThrow({ where: { studentId_date: { studentId: s.id, date } } });
  if (existing.status === "ABSENT") {
    // Marked absent earlier (by hand or automatically), but the student has now arrived.
    const updated = await tx.attendance.update({
      where: { studentId_date: { studentId: s.id, date } },
      data: { status: "PRESENT", source: opts.source, markedAt: at, markedById: opts.markedById },
    });
    return { kind: "ok", student, time: timeInZone(updated.markedAt, opts.timezone) };
  }
  return { kind: "duplicate", student, time: timeInZone(existing.markedAt, opts.timezone) };
}
