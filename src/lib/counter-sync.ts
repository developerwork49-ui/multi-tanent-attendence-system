import "server-only";
import { z } from "zod";
import { counterDb, type Tx } from "@/lib/db";
import type { CounterContext } from "@/lib/auth/dal";
import { markArrival } from "@/lib/attendance-marking";
import { dateOnlyToDb, dbToDateOnly, timeInZone, todayInZone } from "@/lib/dates";
import { tokenFromScan } from "@/lib/students";
import type { ScanResult } from "@/lib/scan-types";
import { autoFinalize } from "@/lib/finalize";
import { WINDOW_CLOSED_MESSAGE } from "@/lib/attendance-window";
import { PlanInactiveError, attendanceBlockedMessage, planAccess } from "@/lib/plan-access";

/** Last automatic-closing check per school (per server instance): at most once a minute. */
const lastFinalizeCheck = new Map<number, number>();

/*
 * Offline-capable counter sync.
 *
 * The counter saves every arrival on the device first (IndexedDB) with an
 * id it generates itself, then sends batches here. Rules:
 *
 * - Idempotent: an event id is processed once. Sending it again (lost
 *   reply, retry, two tabs) returns the stored outcome and changes nothing.
 * - Device clocks are corrected: the device sends its clock time with the
 *   batch; the difference to the server clock is applied to each event.
 * - The attendance window is checked at the ARRIVAL time (device clock
 *   corrected to the server's), not at sync time: a scan made after end +
 *   grace is refused; a scan made inside the window still counts when it
 *   arrives late - within the 2-hour offline buffer it is in before the
 *   absents are marked, after it, it turns the AUTO absent into PRESENT.
 *   Events older than MAX_AGE_DAYS are not applied ("expired").
 * - The device reports how many events it still holds; "0 left" moves its
 *   lastSyncedAt forward, so the day can close without waiting for the
 *   rest of the buffer (see lib/finalize).
 * - No current subscription: the whole batch is refused (PlanInactiveError,
 *   HTTP 402) and the device KEEPS the scans; nothing is marked. Heartbeats
 *   (empty batches) still work.
 */

export const MAX_BATCH = 50;
export const MAX_AGE_DAYS = 31;
/** Below this, a measured clock difference is just network delay. */
const OFFSET_NOISE_MS = 5_000;
const MAX_OFFSET_MS = 400 * 24 * 3600_000;

const event = z.object({
  id: z.uuid(),
  type: z.enum(["scan", "arrive"]),
  code: z.string().max(200).optional(),
  studentId: z.number().int().positive().max(2_147_483_647).optional(),
  /** Device clock, ISO time. */
  at: z.iso.datetime({ offset: true }),
});

export const syncBody = z.object({
  deviceId: z.uuid(),
  deviceName: z.string().trim().min(1).max(120),
  /** Device clock when the batch was sent. */
  sentAt: z.iso.datetime({ offset: true }),
  /** Events the device still holds besides this batch. */
  remaining: z.number().int().min(0).max(1_000_000),
  events: z.array(event).max(MAX_BATCH),
});
export type SyncBody = z.infer<typeof syncBody>;

export type SyncOutcome = { id: string; date: string; result: ScanResult } | { id: string; error: string };

export class DeviceConflict extends Error {}

export async function syncCounter(user: CounterContext, body: SyncBody) {
  const receivedAt = new Date();
  const tz = user.school.timezone;
  let offset = receivedAt.getTime() - new Date(body.sentAt).getTime();
  if (Math.abs(offset) < OFFSET_NOISE_MS || Math.abs(offset) > MAX_OFFSET_MS) offset = 0;

  // Register / refresh the device (inside the first transaction, to keep
  // round trips low). A device id belonging to another school is invisible
  // here (Row-Level Security), so the insert fails: DeviceConflict.
  const pending = body.remaining + body.events.length;
  const registerDevice = async (tx: Tx, done: boolean) => {
    try {
      await tx.counterDevice.upsert({
        where: { id: body.deviceId, schoolId: user.school.id },
        create: { id: body.deviceId, schoolId: user.school.id, userId: user.id, label: body.deviceName, lastSeenAt: receivedAt, pendingCount: pending, lastSyncedAt: done ? receivedAt : null },
        update: { userId: user.id, label: body.deviceName, lastSeenAt: receivedAt, isActive: true, pendingCount: pending, ...(done ? { lastSyncedAt: receivedAt } : {}) },
      });
    } catch {
      throw new DeviceConflict();
    }
  };

  if (body.events.length) {
    const access = await counterDb(user, (tx) => planAccess(tx, user.school.id));
    if (!access.active) {
      await counterDb(user, (tx) => registerDevice(tx, false)).catch(() => {});
      throw new PlanInactiveError(attendanceBlockedMessage(access, "counter"));
    }
  }

  let left = body.remaining;
  if (!body.events.length) {
    // Heartbeat: one transaction.
    await counterDb(user, (tx) => registerDevice(tx, body.remaining === 0));
  }
  const results: SyncOutcome[] = [];
  for (const [i, e] of body.events.entries()) {
    try {
      results.push(await processEvent(user, body.deviceId, e, offset, receivedAt, i === 0 ? (tx) => registerDevice(tx, false) : undefined));
    } catch (error) {
      if (error instanceof DeviceConflict) throw error;
      console.error("counter sync event failed", e.id, error);
      results.push({ id: e.id, error: "Not saved yet; will retry." });
      // The device registration was rolled back with that event: do it on its own.
      if (i === 0) await counterDb(user, (tx) => registerDevice(tx, false));
    }
  }
  if (body.events.length) {
    left += results.filter((r) => "error" in r).length;
    await counterDb(user, (tx) =>
      tx.counterDevice.updateMany({
        where: { id: body.deviceId, schoolId: user.school.id },
        data: { pendingCount: left, ...(left === 0 ? { lastSyncedAt: receivedAt } : {}) },
      }),
    );
  }
  // This computer just delivered everything (or sent a heartbeat): a day whose window closed may now be closed.
  if (left === 0 && Date.now() - (lastFinalizeCheck.get(user.school.id) ?? 0) > 60_000) {
    lastFinalizeCheck.set(user.school.id, Date.now());
    await counterDb(user, (tx) => autoFinalize(tx, user.school.id, tz)).catch((e) => console.error("autoFinalize failed", e));
  }
  return { results, serverTime: receivedAt.toISOString(), today: todayInZone(tz, receivedAt), clockOffsetMs: offset };
}

async function processEvent(
  user: CounterContext,
  deviceId: string,
  e: SyncBody["events"][number],
  offset: number,
  receivedAt: Date,
  /** Runs first inside the same transaction (device registration). */
  before?: (tx: Tx) => Promise<void>,
): Promise<SyncOutcome> {
  const tz = user.school.timezone;
  let at = new Date(new Date(e.at).getTime() + offset);
  // A time in the future can only be a clock problem: use the arrival at the server.
  if (at.getTime() > receivedAt.getTime() + 60_000) at = receivedAt;
  const date = todayInZone(tz, at);

  return counterDb(user, async (tx) => {
    if (before) await before(tx);
    // Same id sent twice at the same moment: the second waits here.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${e.id}, 20))`;
    const seen = await tx.scanEvent.findFirst({ where: { id: e.id, schoolId: user.school.id } });
    if (seen) return { id: e.id, date: dbToDateOnly(seen.date), result: await replay(tx, user.school.id, seen, tz) };

    let result: ScanResult;
    if (receivedAt.getTime() - at.getTime() > MAX_AGE_DAYS * 86400_000) {
      result = { kind: "expired", message: `This offline scan is older than ${MAX_AGE_DAYS} days and was not applied. Use the register to correct that day.` };
    } else if (e.type === "scan") {
      const token = e.code ? tokenFromScan(e.code) : null;
      result = token
        ? await markArrival(tx, { schoolId: user.school.id, timezone: tz, by: { qrToken: token }, source: "QR_SCAN", markedById: user.id, at, who: "counter" })
        : { kind: "invalid" };
    } else if (e.studentId) {
      result = await markArrival(tx, { schoolId: user.school.id, timezone: tz, by: { studentId: e.studentId }, source: "MANUAL", markedById: user.id, at, who: "counter" });
    } else {
      result = { kind: "invalid" };
    }
    await tx.scanEvent.create({
      data: {
        id: e.id,
        schoolId: user.school.id,
        deviceId,
        userId: user.id,
        studentId: "student" in result ? result.student.id : null,
        kind: e.type,
        scannedAt: at,
        receivedAt,
        date: dateOnlyToDb(date),
        result: result.kind,
        clockOffsetMs: offset,
      },
    });
    return { id: e.id, date, result };
  });
}

/** The stored outcome of an event that was already processed. */
async function replay(
  tx: Tx,
  schoolId: number,
  seen: { studentId: number | null; result: string; scannedAt: Date },
  tz: string,
): Promise<ScanResult> {
  const kind = seen.result as ScanResult["kind"];
  const s = seen.studentId
    ? await tx.student.findFirst({
        where: { id: seen.studentId, schoolId },
        select: { id: true, fullName: true, studentCode: true, photoKey: true, classGroup: { select: { name: true } } },
      })
    : null;
  const student = s ? { id: s.id, fullName: s.fullName, studentCode: s.studentCode, photoKey: s.photoKey, className: s.classGroup?.name ?? null } : null;
  const time = timeInZone(seen.scannedAt, tz);
  if ((kind === "ok" || kind === "duplicate") && student) return { kind, student, time };
  if (kind === "inactive" && student) return { kind, student };
  if (kind === "conflict" && student) return { kind, student, message: "Marked absent by staff after this arrival." };
  if (kind === "closed") return { kind, message: WINDOW_CLOSED_MESSAGE };
  if (kind === "early" || kind === "dayoff" || kind === "expired") return { kind, message: "Outside the attendance window." };
  if (kind === "suspended") return { kind, message: "The school's subscription was not active." };
  return { kind: kind === "invalid" ? "invalid" : "unknown" };
}
