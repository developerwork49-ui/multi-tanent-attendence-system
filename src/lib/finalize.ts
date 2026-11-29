import "server-only";
import { Prisma } from "@/generated/prisma/client";
import type { Tx } from "@/lib/db";
import { insertAudit } from "@/lib/audit";
import { addDays, dateOnlyToDb, dbToDateOnly, startOfDayInZone, todayInZone } from "@/lib/dates";
import { fmtMinute, isSchoolDay, type Schedule } from "@/lib/attendance-window";
import { getSchedule } from "@/lib/school-settings";

/*
 * Closing a school day ("finalizing"): every active student without a
 * mark becomes ABSENT with source AUTO.
 *
 * Automatic closing happens only when it is safe:
 *   1. the attendance window is over (end + grace; no window = midnight),
 *   2. attendance was actually taken that day (at least one PRESENT -
 *      otherwise it was probably a holiday),
 *   3. every counter computer in use has reported an empty offline queue
 *      AFTER the window closed (so no scan of that day can still arrive).
 * An admin can close a day anyway ("force"); scans that arrive later and
 * were made inside the window still replace the AUTO absent (see
 * attendance-marking). Closed days can be reopened by an admin.
 *
 * All queries name the school explicitly, so this also works in the
 * system scope (daily job), not only under Row-Level Security.
 */

/** A computer not seen for this long no longer holds up closing a day. */
export const DEVICE_STALE_DAYS = 7;
/** Automatic closing looks back this many days (today included). */
export const AUTO_LOOKBACK_DAYS = 7;

/** When attendance for `date` closes (window end + grace, or the following midnight). */
export function closesAt(schedule: Schedule, date: string, tz: string): Date {
  if (schedule.startMinute === null || schedule.endMinute === null) return startOfDayInZone(addDays(date, 1), tz);
  const minute = Math.min(1440, schedule.endMinute + schedule.graceMinutes + 1);
  return new Date(startOfDayInZone(date, tz).getTime() + minute * 60_000);
}

export type WaitingDevice = { id: string; label: string; lastSeenAt: Date; pendingCount: number; user: string | null };

export type DayState =
  | { kind: "not-school-day" }
  | { kind: "open"; closesAt: Date }
  | { kind: "waiting"; closesAt: Date; devices: WaitingDevice[]; taken: boolean }
  | { kind: "ready"; closesAt: Date; taken: boolean }
  | { kind: "finalized"; closesAt: Date; at: Date; by: string | null; forced: boolean; absent: number }
  | { kind: "reopened"; closesAt: Date; devices: WaitingDevice[] };

/** Counter computers that may still hold scans made on or before `closeAt`. */
async function waitingDevices(tx: Tx, schoolId: number, closeAt: Date): Promise<WaitingDevice[]> {
  const rows = await tx.counterDevice.findMany({
    where: {
      schoolId,
      isActive: true,
      lastSeenAt: { gte: new Date(closeAt.getTime() - DEVICE_STALE_DAYS * 86400_000) },
      OR: [{ lastSyncedAt: null }, { lastSyncedAt: { lt: closeAt } }],
    },
    orderBy: { lastSeenAt: "desc" },
    select: { id: true, label: true, lastSeenAt: true, pendingCount: true, user: { select: { fullName: true } } },
  });
  return rows.map((d) => ({ id: d.id, label: d.label, lastSeenAt: d.lastSeenAt, pendingCount: d.pendingCount, user: d.user?.fullName ?? null }));
}

async function attendanceTaken(tx: Tx, schoolId: number, date: string): Promise<boolean> {
  return (await tx.attendance.count({ where: { schoolId, date: dateOnlyToDb(date), status: "PRESENT" }, take: 1 })) > 0;
}

/** Where `date` stands for the school. */
export async function dayState(tx: Tx, schoolId: number, tz: string, date: string, now = new Date()): Promise<DayState> {
  const schedule = await getSchedule(tx, schoolId);
  const closeAt = closesAt(schedule, date, tz);
  const row = await tx.attendanceDay.findUnique({
    where: { schoolId_date: { schoolId, date: dateOnlyToDb(date) } },
    include: { finalizedBy: { select: { fullName: true } } },
  });
  if (row?.status === "FINALIZED") {
    return { kind: "finalized", closesAt: closeAt, at: row.finalizedAt, by: row.finalizedBy?.fullName ?? null, forced: row.forced, absent: row.absentCount };
  }
  if (row?.status === "REOPENED") return { kind: "reopened", closesAt: closeAt, devices: await waitingDevices(tx, schoolId, closeAt) };
  if (!isSchoolDay(schedule, date)) return { kind: "not-school-day" };
  if (now < closeAt) return { kind: "open", closesAt: closeAt };
  const [devices, taken] = await Promise.all([waitingDevices(tx, schoolId, closeAt), attendanceTaken(tx, schoolId, date)]);
  return devices.length ? { kind: "waiting", closesAt: closeAt, devices, taken } : { kind: "ready", closesAt: closeAt, taken };
}

export type FinalizeResult =
  | { ok: true; absent: number }
  | { ok: false; reason: "open" | "waiting" | "finalized" | "not-school-day" | "reopened" | "not-taken"; closesAt?: Date; devices?: WaitingDevice[] };

/**
 * Closes one day. Without `force` it refuses while computers are still
 * waiting, on days without any attendance, and on reopened days.
 * Never closes a day whose window is still open.
 */
export async function finalizeDay(
  tx: Tx,
  opts: { schoolId: number; tz: string; date: string; byUserId: number | null; force: boolean; now?: Date },
): Promise<FinalizeResult> {
  const now = opts.now ?? new Date();
  const state = await dayState(tx, opts.schoolId, opts.tz, opts.date, now);
  if (state.kind === "finalized") return { ok: false, reason: "finalized" };
  if (state.kind === "open") return { ok: false, reason: "open", closesAt: state.closesAt };
  if (!opts.force) {
    if (state.kind === "not-school-day") return { ok: false, reason: "not-school-day" };
    if (state.kind === "reopened") return { ok: false, reason: "reopened" };
    if (state.kind === "waiting") return { ok: false, reason: "waiting", closesAt: state.closesAt, devices: state.devices };
    if (!state.taken) return { ok: false, reason: "not-taken" };
  } else if (state.kind === "reopened" && now < state.closesAt) {
    return { ok: false, reason: "open", closesAt: state.closesAt };
  }
  const closeAt = closesAt(await getSchedule(tx, opts.schoolId), opts.date, opts.tz);
  const waiting = state.kind === "waiting" || state.kind === "reopened" ? state.devices : [];
  const day = dateOnlyToDb(opts.date);

  // Claim the day first: if two requests try at once, only one goes on.
  const claimed = await tx.$queryRaw<{ date: Date }[]>`
    INSERT INTO attendance_days (school_id, date, status, finalized_at, finalized_by_id, forced, waiting_devices, updated_at)
    VALUES (${opts.schoolId}, ${day}::date, 'FINALIZED', now(), ${opts.byUserId}, ${waiting.length > 0},
            ${waiting.length ? JSON.stringify(waiting.map((d) => ({ label: d.label, pending: d.pendingCount, lastSeenAt: d.lastSeenAt }))) : null}::jsonb, now())
    ON CONFLICT (school_id, date) DO UPDATE
      SET status = 'FINALIZED', finalized_at = now(), finalized_by_id = EXCLUDED.finalized_by_id,
          forced = EXCLUDED.forced, waiting_devices = EXCLUDED.waiting_devices, updated_at = now()
      WHERE attendance_days.status = 'REOPENED' AND ${opts.force}
    RETURNING date`;
  if (!claimed.length) return { ok: false, reason: "finalized" };

  // Students who were enrolled by the time the day closed and have no mark.
  const absent = await tx.$executeRaw`
    INSERT INTO attendance (student_id, date, school_id, status, source, marked_at, marked_by_id)
    SELECT s.id, ${day}::date, s.school_id, 'ABSENT'::attendance_status, 'AUTO'::attendance_source, now(), ${opts.byUserId}
    FROM students s
    WHERE s.school_id = ${opts.schoolId} AND s.status = 'ACTIVE' AND s.created_at < ${closeAt}
    ON CONFLICT (student_id, date) DO NOTHING`;
  await tx.attendanceDay.update({ where: { schoolId_date: { schoolId: opts.schoolId, date: day } }, data: { absentCount: absent } });
  await insertAudit(tx, {
    action: "attendance.finalize",
    schoolId: opts.schoolId,
    actorUserId: opts.byUserId,
    entityType: "attendance_day",
    entityId: opts.date,
    details: { absent, forced: waiting.length > 0, waiting: waiting.map((d) => d.label) } as Prisma.InputJsonValue,
  });
  return { ok: true, absent };
}

/**
 * Closes every recent day that is safe to close (see the rules above).
 * Cheap when there is nothing to do; call it often (counter sync, admin
 * pages, the daily job).
 */
export async function autoFinalize(tx: Tx, schoolId: number, tz: string, now = new Date()): Promise<{ date: string; absent: number }[]> {
  const schedule = await getSchedule(tx, schoolId);
  const today = todayInZone(tz, now);
  const from = addDays(today, -(AUTO_LOOKBACK_DAYS - 1));
  const candidates: string[] = [];
  for (let d = from; d <= today; d = addDays(d, 1)) {
    if (isSchoolDay(schedule, d) && closesAt(schedule, d, tz) <= now) candidates.push(d);
  }
  if (!candidates.length) return [];
  const [done, taken] = await Promise.all([
    tx.attendanceDay.findMany({ where: { schoolId, date: { gte: dateOnlyToDb(from) } }, select: { date: true } }),
    tx.attendance.groupBy({ by: ["date"], where: { schoolId, date: { gte: dateOnlyToDb(from) }, status: "PRESENT" } }),
  ]);
  const closed = new Set(done.map((r) => dbToDateOnly(r.date)));
  const withAttendance = new Set(taken.map((r) => dbToDateOnly(r.date)));
  const out: { date: string; absent: number }[] = [];
  for (const d of candidates) {
    if (closed.has(d) || !withAttendance.has(d)) continue;
    const r = await finalizeDay(tx, { schoolId, tz, date: d, byUserId: null, force: false, now });
    if (r.ok) out.push({ date: d, absent: r.absent });
    else if (r.reason === "waiting") break; // later days wait for the same computers
  }
  return out;
}

/**
 * Undo closing: removes the AUTO absents of that day (manual marks and
 * scans stay) and stops automatic closing for it.
 */
export async function reopenDay(tx: Tx, opts: { schoolId: number; date: string; byUserId: number }): Promise<{ ok: boolean; removed: number }> {
  const day = dateOnlyToDb(opts.date);
  const r = await tx.attendanceDay.updateMany({ where: { schoolId: opts.schoolId, date: day, status: "FINALIZED" }, data: { status: "REOPENED" } });
  if (!r.count) return { ok: false, removed: 0 };
  const removed = await tx.attendance.deleteMany({ where: { schoolId: opts.schoolId, date: day, status: "ABSENT", source: "AUTO" } });
  await insertAudit(tx, {
    action: "attendance.reopen",
    schoolId: opts.schoolId,
    actorUserId: opts.byUserId,
    entityType: "attendance_day",
    entityId: opts.date,
    details: { removed: removed.count },
  });
  return { ok: true, removed: removed.count };
}

/** "08:30" style close time for messages. */
export function closeLabel(schedule: Schedule): string {
  return schedule.startMinute === null || schedule.endMinute === null ? "midnight" : fmtMinute(Math.min(1439, schedule.endMinute + schedule.graceMinutes));
}
