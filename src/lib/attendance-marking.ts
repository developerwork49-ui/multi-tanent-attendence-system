import "server-only";
import type { Tx } from "@/lib/db";
import { timeInZone, todayInZone } from "@/lib/dates";
import { WINDOW_CLOSED_MESSAGE, windowState } from "@/lib/attendance-window";
import { getSchedule } from "@/lib/school-settings";
import { addMarkIfEmpty, readMark, writeMark } from "@/lib/attendance-store";
import { attendanceBlockedMessage, planAccess } from "@/lib/plan-access";
import type { ScanResult } from "@/lib/scan-types";

/*
 * Marking a student present on arrival (card scan, or "mark present" at
 * the counter). Shared by the School Admin scanner and the Counter Portal
 * so both follow exactly the same rules:
 *
 * - the school's subscription must be current (expired = no attendance),
 * - the school's attendance window, a HARD block: refused before the
 *   start, after end + grace ("Attendance window closed..."), and on
 *   non-school days. The time checked is the arrival time: the server's
 *   clock for live scans (School Admin scanner, counter); for scans an
 *   offline counter sends later, the moment of the scan (device clock
 *   corrected to the server's), so a scan made in time still counts,
 * - one attendance per student per day (a day holds one mark in the
 *   month row, so a second arrival is a harmless "already marked", even
 *   at the same moment),
 * - an arrival turns an earlier ABSENT mark into PRESENT (but a manual
 *   ABSENT made after the arrival time stands - see "conflict"),
 * - the earliest arrival time of the day is kept.
 *
 * Runs inside the caller's scope (school admin or counter); every lookup
 * names the school explicitly as well as being limited by Row-Level Security.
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
    /** Who sees the "subscription not active" message. */
    who?: "admin" | "counter";
  },
): Promise<ScanResult> {
  const at = opts.at ?? new Date();
  const access = await planAccess(tx, opts.schoolId);
  if (!access.active) return { kind: "suspended", message: attendanceBlockedMessage(access, opts.who ?? "admin") };

  const w = windowState(await getSchedule(tx, opts.schoolId), opts.timezone, at);
  if (w.kind === "before") return { kind: "early", message: `Attendance opens at ${w.opensAt}.` };
  if (w.kind === "closed") return { kind: "closed", message: WINDOW_CLOSED_MESSAGE };
  if (w.kind === "dayoff") return { kind: "dayoff", message: "Today is not a school day in your attendance settings." };

  const s = await tx.student.findFirst({
    where: { schoolId: opts.schoolId, ...("qrToken" in opts.by ? { qrToken: opts.by.qrToken } : { id: opts.by.studentId }) },
    select: { id: true, fullName: true, studentCode: true, status: true, photoKey: true, classGroup: { select: { name: true } } },
  });
  if (!s) return { kind: "unknown" };
  const student = { id: s.id, fullName: s.fullName, studentCode: s.studentCode, photoKey: s.photoKey, className: s.classGroup?.name ?? null };
  if (s.status !== "ACTIVE") return { kind: "inactive", student };

  const date = todayInZone(opts.timezone, at);
  const arrival = { status: "PRESENT" as const, source: opts.source, markedAt: at, markedById: opts.markedById };
  if (await addMarkIfEmpty(tx, opts.schoolId, s.id, date, arrival)) return { kind: "ok", student, time: timeInZone(at, opts.timezone) };

  // The day already has a mark (the month row is now locked by us).
  const existing = await readMark(tx, opts.schoolId, s.id, date);
  if (!existing) {
    await writeMark(tx, opts.schoolId, s.id, date, arrival);
    return { kind: "ok", student, time: timeInZone(at, opts.timezone) };
  }
  if (existing.status === "ABSENT") {
    // A staff member marked this student absent AFTER the arrival happened
    // (possible when an offline counter syncs late): the newer, human
    // decision stands. The arrival is still kept in the scan log.
    if (existing.source === "MANUAL" && existing.markedAt > at) {
      return {
        kind: "conflict",
        student,
        message: `Marked absent by staff at ${timeInZone(existing.markedAt, opts.timezone)}, after this arrival (${timeInZone(at, opts.timezone)}). Correct the register if the student was present.`,
      };
    }
    // Marked absent earlier (by hand or automatically), but the student has now arrived.
    await writeMark(tx, opts.schoolId, s.id, date, arrival);
    return { kind: "ok", student, time: timeInZone(at, opts.timezone) };
  }
  if (existing.markedAt.getTime() > at.getTime() + 999) {
    // An earlier arrival reached us late (offline counter): keep the earliest time.
    await writeMark(tx, opts.schoolId, s.id, date, { ...existing, markedAt: at });
    return { kind: "duplicate", student, time: timeInZone(at, opts.timezone) };
  }
  return { kind: "duplicate", student, time: timeInZone(existing.markedAt, opts.timezone) };
}
