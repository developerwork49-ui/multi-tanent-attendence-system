import "server-only";
import { Prisma } from "@/generated/prisma/client";
import type { Tx } from "@/lib/db";
import { insertAudit } from "@/lib/audit";
import { addDays, dateOnlyToDb, dbToDateOnly, startOfDayInZone, todayInZone } from "@/lib/dates";
import { isSchoolDay, type Schedule } from "@/lib/attendance-window";
import { getSchedule } from "@/lib/school-settings";
import { dayCounts, markUnmarkedAbsent, presentPerDay } from "@/lib/attendance-store";
import { planAccess } from "@/lib/plan-access";

/*
 * Closing a school day ("finalizing") is fully automatic: there is no
 * manual "close" button. Every active student without a mark becomes
 * ABSENT with source AUTO.
 *
 *   start .. end + grace        scanning open (window, see attendance-window)
 *   after end + grace           scanning is refused. The day closes at once
 *                               if every counter computer has reported in.
 *   end + grace + 2 hours       offline counters had their buffer: the day
 *                               closes anyway, whoever is still offline.
 *
 * A day is closed only when attendance was actually taken (at least one
 * PRESENT). A school day with no one present is treated as a holiday and
 * left alone; staff can still mark it in the register (Edit mode).
 *
 * After closing, nothing is locked:
 *   - an offline counter that syncs later still turns an AUTO absent into
 *     PRESENT if the scan was made inside the window (attendance-marking),
 *   - the School Admin (any day) and counters (last 7 days) can change any
 *     mark in the register's Edit mode.
 *
 * What runs the closing: the daily Vercel Cron job (/api/cron/daily, every
 * school by its own schedule and time zone), and, so it happens close to
 * the moment during the day, every counter sync/heartbeat and every School
 * Admin dashboard/register page view. Repeated runs are harmless.
 *
 * All queries name the school explicitly, so this also works in the
 * system scope (daily job), not only under Row-Level Security.
 */

/** How long offline counter computers get, after the window closes, to send their scans. */
export const OFFLINE_BUFFER_MINUTES = 120;
/** A computer not seen for this long no longer holds up closing a day. */
export const DEVICE_STALE_DAYS = 7;
/** Automatic closing looks back this many days (today included). */
export const AUTO_LOOKBACK_DAYS = 7;

/** When scanning for `date` ends (window end + grace, or the following midnight without a window). */
export function closesAt(schedule: Schedule, date: string, tz: string): Date {
  if (schedule.startMinute === null || schedule.endMinute === null) return startOfDayInZone(addDays(date, 1), tz);
  const minute = Math.min(1440, schedule.endMinute + schedule.graceMinutes + 1);
  return new Date(startOfDayInZone(date, tz).getTime() + minute * 60_000);
}

/** When absents are marked even if counter computers are still offline. */
export function absentDeadline(closeAt: Date): Date {
  return new Date(closeAt.getTime() + OFFLINE_BUFFER_MINUTES * 60_000);
}

export type WaitingDevice = { id: string; label: string; lastSeenAt: Date; pendingCount: number; user: string | null };

export type DayState =
  | { kind: "not-school-day" }
  | { kind: "open"; closesAt: Date; deadline: Date }
  /** Scanning closed; offline counters still have until `deadline` to send their scans. */
  | { kind: "waiting"; closesAt: Date; deadline: Date; devices: WaitingDevice[]; taken: boolean }
  /** Scanning closed and nothing holds the day up (closed by the next check, unless no one was present). */
  | { kind: "ready"; closesAt: Date; deadline: Date; taken: boolean }
  | { kind: "finalized"; closesAt: Date; at: Date; forced: boolean; absent: number; waiting: string[] };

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

/** Where `date` stands for the school. */
export async function dayState(tx: Tx, schoolId: number, tz: string, date: string, now = new Date()): Promise<DayState> {
  const schedule = await getSchedule(tx, schoolId);
  const closeAt = closesAt(schedule, date, tz);
  const deadline = absentDeadline(closeAt);
  const row = await tx.attendanceDay.findUnique({ where: { schoolId_date: { schoolId, date: dateOnlyToDb(date) } } });
  if (row?.status === "FINALIZED") {
    const waiting = Array.isArray(row.waitingDevices) ? row.waitingDevices.map((d) => String((d as { label?: unknown })?.label ?? "")).filter(Boolean) : [];
    return { kind: "finalized", closesAt: closeAt, at: row.finalizedAt, forced: row.forced, absent: row.absentCount, waiting };
  }
  if (!isSchoolDay(schedule, date)) return { kind: "not-school-day" };
  if (now < closeAt) return { kind: "open", closesAt: closeAt, deadline };
  const [devices, counts] = await Promise.all([
    now < deadline ? waitingDevices(tx, schoolId, closeAt) : Promise.resolve([]),
    dayCounts(tx, schoolId, date),
  ]);
  const taken = counts.present > 0;
  return devices.length ? { kind: "waiting", closesAt: closeAt, deadline, devices, taken } : { kind: "ready", closesAt: closeAt, deadline, taken };
}

export type FinalizeResult =
  | { ok: true; absent: number; forced: boolean }
  | { ok: false; reason: "open" | "waiting" | "finalized" | "not-school-day" | "not-taken"; closesAt?: Date; deadline?: Date; devices?: WaitingDevice[] };

/**
 * Closes one day automatically, when the rules allow it (see above).
 * Never closes a day whose window is still open.
 */
export async function finalizeDay(tx: Tx, opts: { schoolId: number; tz: string; date: string; now?: Date }): Promise<FinalizeResult> {
  const now = opts.now ?? new Date();
  const state = await dayState(tx, opts.schoolId, opts.tz, opts.date, now);
  if (state.kind === "finalized") return { ok: false, reason: "finalized" };
  if (state.kind === "not-school-day") return { ok: false, reason: "not-school-day" };
  if (state.kind === "open") return { ok: false, reason: "open", closesAt: state.closesAt, deadline: state.deadline };
  if (state.kind === "waiting") return { ok: false, reason: "waiting", closesAt: state.closesAt, deadline: state.deadline, devices: state.devices };
  if (!state.taken) return { ok: false, reason: "not-taken" };

  // Past the 2-hour buffer: computers that never reported in are recorded (the day was closed without them).
  const late = now >= state.deadline ? await waitingDevices(tx, opts.schoolId, state.closesAt) : [];
  const day = dateOnlyToDb(opts.date);

  // Claim the day first: if two requests try at once, only one goes on.
  // (A day "reopened" by the old manual tool is closed automatically again.)
  const claimed = await tx.$queryRaw<{ date: Date }[]>`
    INSERT INTO attendance_days (school_id, date, status, finalized_at, finalized_by_id, forced, waiting_devices, updated_at)
    VALUES (${opts.schoolId}, ${day}::date, 'FINALIZED', now(), NULL, ${late.length > 0},
            ${late.length ? JSON.stringify(late.map((d) => ({ label: d.label, pending: d.pendingCount, lastSeenAt: d.lastSeenAt }))) : null}::jsonb, now())
    ON CONFLICT (school_id, date) DO UPDATE
      SET status = 'FINALIZED', finalized_at = now(), finalized_by_id = NULL,
          forced = EXCLUDED.forced, waiting_devices = EXCLUDED.waiting_devices, updated_at = now()
      WHERE attendance_days.status = 'REOPENED'
    RETURNING date`;
  if (!claimed.length) return { ok: false, reason: "finalized" };

  // Students who were enrolled by the time the window closed and have no mark.
  const absent = await markUnmarkedAbsent(tx, { schoolId: opts.schoolId, date: opts.date, byUserId: null, createdBefore: state.closesAt });
  await tx.attendanceDay.update({ where: { schoolId_date: { schoolId: opts.schoolId, date: day } }, data: { absentCount: absent } });
  await insertAudit(tx, {
    action: "attendance.finalize",
    schoolId: opts.schoolId,
    actorUserId: null,
    entityType: "attendance_day",
    entityId: opts.date,
    details: { absent, forced: late.length > 0, waiting: late.map((d) => d.label) } as Prisma.InputJsonValue,
  });
  return { ok: true, absent, forced: late.length > 0 };
}

/**
 * Closes every recent day whose time has come (see the rules above).
 * Cheap when there is nothing to do; call it often (counter sync, admin
 * pages, the daily job).
 */
export async function autoFinalize(tx: Tx, schoolId: number, tz: string, now = new Date()): Promise<{ date: string; absent: number }[]> {
  // No current subscription = no attendance at all, automatic absents included.
  if (!(await planAccess(tx, schoolId, now)).active) return [];
  const schedule = await getSchedule(tx, schoolId);
  const today = todayInZone(tz, now);
  const from = addDays(today, -(AUTO_LOOKBACK_DAYS - 1));
  const candidates: string[] = [];
  for (let d = from; d <= today; d = addDays(d, 1)) {
    if (isSchoolDay(schedule, d) && closesAt(schedule, d, tz) <= now) candidates.push(d);
  }
  if (!candidates.length) return [];
  const [done, taken] = await Promise.all([
    tx.attendanceDay.findMany({ where: { schoolId, date: { gte: dateOnlyToDb(from) }, status: "FINALIZED" }, select: { date: true } }),
    presentPerDay(tx, schoolId, from, today),
  ]);
  const closed = new Set(done.map((r) => dbToDateOnly(r.date)));
  const out: { date: string; absent: number }[] = [];
  for (const d of candidates) {
    if (closed.has(d) || !taken.has(d)) continue;
    const r = await finalizeDay(tx, { schoolId, tz, date: d, now });
    if (r.ok) out.push({ date: d, absent: r.absent });
  }
  return out;
}
