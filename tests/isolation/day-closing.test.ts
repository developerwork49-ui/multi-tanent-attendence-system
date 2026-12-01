/**
 * Attendance schedule + automatic day closing (12-hour times, hard
 * scanning window, 2-hour offline-counter buffer, edits after closing).
 *
 * Runs straight against the database with chosen clock times (no web
 * server, no build, no waiting), so it is light enough for a small laptop:
 *
 *   npm run test:isolation
 *
 * Every school here uses 8:00 AM - 9:00 AM + 30 min grace (Asia/Karachi)
 * and YESTERDAY as the school day:
 *   9:30 AM  last minute anyone can scan (scans from 9:31 are refused)
 *   9:31 AM  absents are marked if every counter has reported in
 *  11:31 AM  absents are marked anyway (2-hour buffer for offline counters)
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { cleanup, db, makeSchool, markOn, sys, uid } from "../e2e/lib";
import { withCounterScope, withSchoolScope } from "../../src/lib/db-scope";
import { addDays, dateOnlyToDb, startOfDayInZone, timeInZone, todayInZone } from "../../src/lib/dates";
import {
  WINDOW_CLOSED_MESSAGE,
  describeSchedule,
  fmtMinute,
  from12h,
  parseTime,
  to12h,
  windowState,
  type Schedule,
} from "../../src/lib/attendance-window";
import { scheduleSchema } from "../../src/lib/validation/school-settings";
import { markArrival } from "../../src/lib/attendance-marking";
import { writeMark } from "../../src/lib/attendance-store";
import { OFFLINE_BUFFER_MINUTES, absentDeadline, autoFinalize, closesAt, dayState } from "../../src/lib/finalize";

after(async () => {
  await cleanup();
  await db.$disconnect();
});

const TZ = "Asia/Karachi";
const DAY = 86400_000;
const SCHEDULE: Schedule = { startMinute: 480, endMinute: 540, graceMinutes: 30, workingDays: 127 };
const day = () => addDays(todayInZone(TZ), -1);
/** Yesterday at hh:mm in the school's time zone. */
const at = (hh: number, mm: number) => new Date(startOfDayInZone(day(), TZ).getTime() + (hh * 60 + mm) * 60_000);

async function school() {
  const s = await makeSchool({ timezone: TZ });
  await sys(async (tx) => {
    await tx.schoolSettings.create({
      data: { schoolId: s.id, attendanceStartMinute: 480, attendanceEndMinute: 540, graceMinutes: 30, workingDays: 127 },
    });
    // The subscription must already be running "yesterday morning".
    await tx.subscription.updateMany({ where: { schoolId: s.id }, data: { startsAt: new Date(Date.now() - 10 * DAY) } });
  });
  return s;
}

const kid = (schoolId: number) =>
  sys((tx) =>
    tx.student.create({
      data: { schoolId, studentCode: `DC-${uid()}`, fullName: `Day Close ${uid()}`, qrToken: randomBytes(16).toString("base64url"), createdAt: new Date(Date.now() - 5 * DAY) },
    }),
  );

/** A counter computer as the sync API leaves it: last contact and last "nothing left to send". */
const device = (schoolId: number, label: string, lastSeenAt: Date, lastSyncedAt: Date | null, pendingCount = 0) =>
  sys((tx) => tx.counterDevice.create({ data: { id: randomUUID(), schoolId, label, lastSeenAt, lastSyncedAt, pendingCount } }));

/** An arrival as the counter (live or offline sync) records it, made at `when`. */
const arrive = (schoolId: number, studentId: number, when: Date) =>
  withCounterScope(db, schoolId, (tx) =>
    markArrival(tx, { schoolId, timezone: TZ, by: { studentId }, source: "QR_SCAN", markedById: null, at: when, who: "counter" }),
  );

/** What the daily cron job / page views run for one school, at a chosen moment. */
const runClosing = (schoolId: number, now: Date) => withSchoolScope(db, schoolId, (tx) => autoFinalize(tx, schoolId, TZ, now));
const state = (schoolId: number, now: Date) => withSchoolScope(db, schoolId, (tx) => dayState(tx, schoolId, TZ, day(), now));
const dayRow = (schoolId: number) => sys((tx) => tx.attendanceDay.findUnique({ where: { schoolId_date: { schoolId, date: dateOnlyToDb(day()) } } }));

test("12-hour times", async (t) => {
  await t.test("minutes <-> 12-hour clock", () => {
    assert.equal(fmtMinute(0), "12:00 AM");
    assert.equal(fmtMinute(510), "8:30 AM");
    assert.equal(fmtMinute(720), "12:00 PM");
    assert.equal(fmtMinute(785), "1:05 PM");
    assert.equal(fmtMinute(1439), "11:59 PM");
    assert.deepEqual(to12h(0), { hour: 12, minute: 0, period: "AM" });
    assert.deepEqual(to12h(750), { hour: 12, minute: 30, period: "PM" });
    assert.equal(from12h(12, 0, "AM"), 0);
    assert.equal(from12h(12, 30, "PM"), 750);
    assert.equal(from12h(7, 45, "PM"), 1185);
    assert.equal(from12h(13, 0, "PM"), null);
    assert.equal(from12h(0, 0, "AM"), null);
    assert.equal(parseTime("7:45 AM"), 465);
    assert.equal(parseTime("7:45 pm"), 1185);
    assert.equal(parseTime("07:45"), 465, "24-hour text still accepted");
    assert.equal(parseTime("13:00 PM"), null);
    assert.equal(parseTime("25:00"), null);
  });

  await t.test("times are shown with AM/PM", () => {
    assert.equal(timeInZone(new Date("2026-12-01T09:05:07Z"), TZ), "2:05 PM");
    assert.equal(timeInZone(new Date("2026-12-01T09:05:07Z"), TZ, true), "2:05:07 PM");
    assert.equal(timeInZone(new Date("2026-12-01T00:30:00Z"), "UTC"), "12:30 AM");
    assert.equal(timeInZone(new Date("2026-12-01T12:00:00Z"), "UTC"), "12:00 PM");
  });

  await t.test("the schedule form takes 12-hour times", () => {
    const ok = scheduleSchema.safeParse({ start: "7:45 AM", end: "8:30 AM", grace: "20", days: ["1"] });
    assert.ok(ok.success);
    assert.equal(ok.data.startMinute, 465);
    assert.equal(ok.data.endMinute, 510);
    assert.equal(describeSchedule(ok.data), "7:45 AM – 8:30 AM (+20 min grace) · Mon");
    const pm = scheduleSchema.safeParse({ start: "12:30 PM", end: "1:15 PM", grace: "0", days: ["1"] });
    assert.ok(pm.success);
    assert.deepEqual([pm.data.startMinute, pm.data.endMinute], [750, 795]);
    const wrongWay = scheduleSchema.safeParse({ start: "8:00 PM", end: "9:00 AM", grace: "30", days: ["1"] });
    assert.ok(!wrongWay.success);
    assert.match(JSON.stringify(wrongWay.error.issues), /check AM \/ PM/);
    const allDay = scheduleSchema.safeParse({ start: "", end: "", grace: "30", days: ["1", "2"] });
    assert.ok(allDay.success);
    assert.equal(allDay.data.startMinute, null);
  });
});

test("scanning window is a hard block", async (t) => {
  await t.test("window states by the clock", () => {
    assert.equal(windowState(SCHEDULE, TZ, at(7, 59)).kind, "before");
    assert.equal(windowState(SCHEDULE, TZ, at(8, 0)).kind, "open");
    assert.equal(windowState(SCHEDULE, TZ, at(9, 15)).kind, "late");
    assert.equal(windowState(SCHEDULE, TZ, at(9, 30)).kind, "late");
    assert.deepEqual(windowState(SCHEDULE, TZ, at(9, 31)), { kind: "closed", closedAt: "9:30 AM" });
    assert.equal(closesAt(SCHEDULE, day(), TZ).getTime(), at(9, 31).getTime());
    assert.equal(absentDeadline(at(9, 31)).getTime(), at(9, 31).getTime() + OFFLINE_BUFFER_MINUTES * 60_000);
  });

  await t.test("a scan after end + grace is refused with the admin message; nothing is written", async () => {
    const s = await school();
    const [a, b, c] = [await kid(s.id), await kid(s.id), await kid(s.id)];
    const late = await arrive(s.id, a.id, at(9, 31));
    assert.equal(late.kind, "closed");
    assert.equal("message" in late && late.message, WINDOW_CLOSED_MESSAGE);
    assert.equal(WINDOW_CLOSED_MESSAGE, "Attendance window closed. Please contact the admin to update your attendance manually.");
    assert.equal(await markOn(a.id, day()), null);

    const grace = await arrive(s.id, b.id, at(9, 30));
    assert.equal(grace.kind, "ok", "inside the grace period: still present");
    assert.equal("time" in grace && grace.time, "9:30 AM");
    assert.equal((await markOn(b.id, day()))?.status, "PRESENT");
    assert.equal((await arrive(s.id, c.id, at(7, 59))).kind, "early");
  });

  await t.test("the School Admin scanner (school scope) follows the same rule", async () => {
    const s = await school();
    const a = await kid(s.id);
    const r = await withSchoolScope(db, s.id, (tx) =>
      markArrival(tx, { schoolId: s.id, timezone: TZ, by: { studentId: a.id }, source: "QR_SCAN", markedById: null, at: at(10, 0) }),
    );
    assert.equal(r.kind, "closed");
    assert.equal("message" in r && r.message, WINDOW_CLOSED_MESSAGE);
  });
});

test("automatic day closing", async (t) => {
  await t.test("all counters online: absents right after end + grace, no button", async () => {
    const s = await school();
    const [p, a1, a2] = [await kid(s.id), await kid(s.id), await kid(s.id)];
    await device(s.id, "Gate PC", at(9, 40), at(9, 40));
    assert.equal((await arrive(s.id, p.id, at(8, 5))).kind, "ok");

    assert.deepEqual(await runClosing(s.id, at(9, 20)), [], "window still open");
    assert.equal((await state(s.id, at(9, 20))).kind, "open");

    assert.deepEqual(await runClosing(s.id, at(9, 45)), [{ date: day(), absent: 2 }]);
    const row = await dayRow(s.id);
    assert.equal(row?.status, "FINALIZED");
    assert.equal(row?.finalizedById, null, "closed automatically");
    assert.equal(row?.forced, false);
    for (const k of [a1, a2]) {
      const m = await markOn(k.id, day());
      assert.equal(m?.status, "ABSENT");
      assert.equal(m?.source, "AUTO");
    }
    assert.equal((await markOn(p.id, day()))?.status, "PRESENT");
    assert.deepEqual(await runClosing(s.id, at(12, 0)), [], "running again changes nothing");
  });

  await t.test("offline counter syncs inside the 2-hour buffer: its scans are in before absents are marked", async () => {
    const s = await school();
    const [p, offlineKid, absent] = [await kid(s.id), await kid(s.id), await kid(s.id)];
    const gate = await device(s.id, "Back gate", at(7, 50), at(7, 50), 3);
    await arrive(s.id, p.id, at(8, 5));

    assert.deepEqual(await runClosing(s.id, at(10, 0)), [], "waiting for the offline counter");
    const waiting = await state(s.id, at(10, 0));
    assert.equal(waiting.kind, "waiting");
    assert.equal(waiting.kind === "waiting" && waiting.deadline.getTime(), at(11, 31).getTime());
    assert.equal(await markOn(absent.id, day()), null);

    // 10:30 AM: it comes online and sends its 8:20 AM scan, then reports an empty queue.
    assert.equal((await arrive(s.id, offlineKid.id, at(8, 20))).kind, "ok");
    await sys((tx) => tx.counterDevice.update({ where: { id: gate.id }, data: { lastSeenAt: at(10, 30), lastSyncedAt: at(10, 30), pendingCount: 0 } }));

    assert.deepEqual(await runClosing(s.id, at(10, 31)), [{ date: day(), absent: 1 }], "closes as soon as it has reported in");
    assert.equal((await dayRow(s.id))?.forced, false);
    assert.equal((await markOn(offlineKid.id, day()))?.status, "PRESENT");
    assert.equal((await markOn(absent.id, day()))?.source, "AUTO");
  });

  await t.test("offline counter misses the buffer: absents for everyone at end + grace + 2 h; a late sync still turns AUTO absent into PRESENT", async () => {
    const s = await school();
    const [p, lateSynced, scannedTooLate, edited] = [await kid(s.id), await kid(s.id), await kid(s.id), await kid(s.id)];
    await device(s.id, "Library PC", at(7, 50), at(7, 50), 4);
    await arrive(s.id, p.id, at(8, 5));

    assert.deepEqual(await runClosing(s.id, at(11, 30)), [], "still inside the 2-hour buffer");
    assert.deepEqual(await runClosing(s.id, at(11, 31)), [{ date: day(), absent: 3 }], "buffer over: closed without the offline computer");
    const row = await dayRow(s.id);
    assert.equal(row?.forced, true);
    assert.match(JSON.stringify(row?.waitingDevices), /Library PC/);
    assert.equal((await state(s.id, at(12, 0))).kind, "finalized");

    // 1:00 PM: the computer finally syncs. A scan made in time wins over the automatic absent...
    assert.equal((await arrive(s.id, lateSynced.id, at(8, 20))).kind, "ok");
    const m = await markOn(lateSynced.id, day());
    assert.equal(m?.status, "PRESENT");
    assert.equal(m?.source, "QR_SCAN");
    // ...a scan made after the window is still refused.
    assert.equal((await arrive(s.id, scannedTooLate.id, at(9, 45))).kind, "closed");
    assert.equal((await markOn(scannedTooLate.id, day()))?.source, "AUTO");

    // Edit mode after closing: the office corrects marks by hand (School Admin scope)...
    await withSchoolScope(db, s.id, (tx) => writeMark(tx, s.id, edited.id, day(), { status: "PRESENT", source: "MANUAL", markedAt: new Date(), markedById: null }));
    // ...and a counter does the same for the last 7 days (counter scope).
    await withCounterScope(db, s.id, (tx) => writeMark(tx, s.id, scannedTooLate.id, day(), { status: "PRESENT", source: "MANUAL", markedAt: new Date(), markedById: null }));
    // Closing again never overwrites a correction.
    assert.deepEqual(await runClosing(s.id, at(23, 0)), []);
    assert.equal((await markOn(edited.id, day()))?.status, "PRESENT");
    assert.equal((await markOn(scannedTooLate.id, day()))?.source, "MANUAL");
    // A manual ABSENT made after an arrival stands against that arrival synced later.
    await withSchoolScope(db, s.id, (tx) => writeMark(tx, s.id, p.id, day(), { status: "ABSENT", source: "MANUAL", markedAt: new Date(), markedById: null }));
    assert.equal((await arrive(s.id, p.id, at(8, 5))).kind, "conflict");
    assert.equal((await markOn(p.id, day()))?.status, "ABSENT");
  });

  await t.test("stale computers (not seen for 7 days) don't hold the day up", async () => {
    const s = await school();
    const [p, a] = [await kid(s.id), await kid(s.id)];
    await device(s.id, "Old PC", new Date(at(9, 31).getTime() - 8 * DAY), null, 9);
    await arrive(s.id, p.id, at(8, 5));
    assert.deepEqual(await runClosing(s.id, at(9, 32)), [{ date: day(), absent: 1 }]);
    assert.equal((await markOn(a.id, day()))?.status, "ABSENT");
  });

  await t.test("no one present (holiday): not closed, even after the buffer", async () => {
    const s = await school();
    const a = await kid(s.id);
    assert.deepEqual(await runClosing(s.id, at(23, 0)), []);
    assert.equal(await dayRow(s.id), null);
    assert.equal(await markOn(a.id, day()), null);
    const st = await state(s.id, at(23, 0));
    assert.equal(st.kind === "ready" && st.taken, false);
  });

  await t.test("a day 'reopened' by the old manual tool is closed automatically again", async () => {
    const s = await school();
    const [p, a] = [await kid(s.id), await kid(s.id)];
    await arrive(s.id, p.id, at(8, 5));
    await sys((tx) => tx.attendanceDay.create({ data: { schoolId: s.id, date: dateOnlyToDb(day()), status: "REOPENED" } }));
    assert.deepEqual(await runClosing(s.id, at(9, 45)), [{ date: day(), absent: 1 }]);
    assert.equal((await dayRow(s.id))?.status, "FINALIZED");
    assert.equal((await markOn(a.id, day()))?.source, "AUTO");
  });

  await t.test("the daily job closes every school by its own time zone", async () => {
    // A school in New York: its window ends at 9:30 AM New York time, not Karachi time.
    const ny = await makeSchool({ timezone: "America/New_York" });
    await sys(async (tx) => {
      await tx.schoolSettings.create({ data: { schoolId: ny.id, attendanceStartMinute: 480, attendanceEndMinute: 540, graceMinutes: 30, workingDays: 127 } });
      await tx.subscription.updateMany({ where: { schoolId: ny.id }, data: { startsAt: new Date(Date.now() - 10 * DAY) } });
    });
    const nyDay = addDays(todayInZone("America/New_York"), -1);
    const nyAt = (hh: number, mm: number) => new Date(startOfDayInZone(nyDay, "America/New_York").getTime() + (hh * 60 + mm) * 60_000);
    const [p, a] = [await kid(ny.id), await kid(ny.id)];
    const r = await withCounterScope(db, ny.id, (tx) =>
      markArrival(tx, { schoolId: ny.id, timezone: "America/New_York", by: { studentId: p.id }, source: "QR_SCAN", markedById: null, at: nyAt(8, 10), who: "counter" }),
    );
    assert.equal(r.kind, "ok");
    const close = (now: Date) => withSchoolScope(db, ny.id, (tx) => autoFinalize(tx, ny.id, "America/New_York", now));
    assert.deepEqual(await close(nyAt(9, 30)), []);
    assert.deepEqual(await close(nyAt(9, 31)), [{ date: nyDay, absent: 1 }]);
    assert.equal((await markOn(a.id, nyDay))?.source, "AUTO");
  });
});
