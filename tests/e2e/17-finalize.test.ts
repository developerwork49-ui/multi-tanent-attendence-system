import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Client, Form, makeSchool, markOn, sys, testEmail, testPassword, uid } from "./lib";
import { newQrToken, qrPayload } from "../../src/lib/students";
import { addDays, dateOnlyToDb, startOfDayInZone, todayInZone } from "../../src/lib/dates";
import { minuteInZone } from "../../src/lib/attendance-window";

/*
 * Closing days: fully automatic. Uses YESTERDAY with no time window, so
 * scanning for that day closed at midnight whatever time the tests run.
 * (Exact timings - end + grace, the 2-hour buffer - are covered without a
 * server in tests/isolation/day-closing.test.ts.)
 */
const TZ = "Asia/Karachi";
const DAY = 86400_000;
const yesterday = () => addDays(todayInZone(TZ), -1);
const noonYesterday = () => new Date(startOfDayInZone(yesterday(), TZ).getTime() + 12 * 3600_000);

async function student(schoolId: number, extra: { status?: "ACTIVE" | "INACTIVE"; createdAt?: Date } = {}) {
  return sys((tx) =>
    tx.student.create({
      data: { schoolId, studentCode: `F-${uid()}`, fullName: `Final Kid ${uid()}`, qrToken: newQrToken(), status: extra.status ?? "ACTIVE", createdAt: extra.createdAt ?? new Date(Date.now() - 3 * DAY) },
    }),
  );
}

async function setup() {
  const school = await makeSchool({ timezone: TZ });
  const admin = new Client();
  await admin.login(school.admin.email, school.admin.password);
  const login = { email: testEmail("counter"), password: testPassword() };
  await admin.action("/school/counters", "addCounter", [undefined, new Form({ fullName: "Gate", email: login.email, password: login.password })]);
  const counter = new Client();
  await counter.login(login.email, login.password);
  const sync = (deviceId: string, events: { id?: string; type: "scan" | "arrive"; code?: string; studentId?: number; at: Date }[], remaining = 0) =>
    counter.json<{ results: { result?: { kind: string } }[] }>("/api/counter/sync", {
      deviceId,
      deviceName: "Gate PC",
      sentAt: new Date().toISOString(),
      remaining,
      events: events.map((e) => ({ ...e, id: e.id ?? randomUUID(), at: e.at.toISOString() })),
    });
  return { school, admin, counter, sync };
}

const dayRow = (schoolId: number, date = yesterday()) => sys((tx) => tx.attendanceDay.findUnique({ where: { schoolId_date: { schoolId, date: dateOnlyToDb(date) } } }));
const mark = (studentId: number, date = yesterday()) => markOn(studentId, date);

/** Yesterday (no time window) closes at midnight; offline counters then get 2 hours, until 2:00 AM today. */
const bufferOver = () => Date.now() >= startOfDayInZone(todayInZone(TZ), TZ).getTime() + 2 * 3600_000 + 60_000;

test("Closing days: fully automatic, 2-hour buffer for offline counters", async (t) => {
  await t.test("an offline counter can't hold a day up past the buffer; a late in-window scan still counts", async (tt) => {
    if (!bufferOver()) return tt.skip("runs after 2:00 AM Karachi time");
    const { school, admin, sync } = await setup();
    const [present, absent1, absent2] = [await student(school.id), await student(school.id), await student(school.id)];
    const inactive = await student(school.id, { status: "INACTIVE" });
    const newcomer = await student(school.id, { createdAt: new Date() });
    const office = randomUUID();

    // The office computer still holds 3 scans and never reports in.
    await sync(office, [], 3);
    await sync(randomUUID(), [{ type: "scan", code: qrPayload(present.qrToken), at: noonYesterday() }]);
    await admin.get("/school/attendance");
    const row = await dayRow(school.id);
    assert.equal(row?.status, "FINALIZED");
    assert.equal(row?.finalizedById, null, "closed automatically");
    assert.equal(row?.forced, true, "closed without the offline computer");
    assert.match(JSON.stringify(row?.waitingDevices), /Gate PC/);
    assert.equal(row?.absentCount, 2);
    for (const s of [absent1, absent2]) {
      const m = await mark(s.id);
      assert.equal(m?.status, "ABSENT");
      assert.equal(m?.source, "AUTO");
    }
    assert.equal((await mark(present.id))?.status, "PRESENT");
    assert.equal(await mark(inactive.id), null, "inactive students are not marked");
    assert.equal(await mark(newcomer.id), null, "students added after the day are not marked");

    // The office computer finally sends a scan made inside the window: it wins over the automatic absent.
    const late = await sync(office, [{ type: "arrive", studentId: absent1.id, at: new Date(noonYesterday().getTime() - 2 * 3600_000) }]);
    assert.equal(late.data!.results[0].result?.kind, "ok");
    assert.equal((await mark(absent1.id))?.status, "PRESENT");
  });

  await t.test("Edit mode still works after the day is closed (School Admin and counter)", async () => {
    const { school, admin, counter, sync } = await setup();
    const [p, a, b] = [await student(school.id), await student(school.id), await student(school.id)];
    await sync(randomUUID(), [{ type: "arrive", studentId: p.id, at: noonYesterday() }], 0);
    assert.equal((await dayRow(school.id))?.status, "FINALIZED");
    assert.equal((await mark(a.id))?.source, "AUTO");

    const r = await admin.action<{ ok: boolean }>("/school/attendance", "setAttendance", [a.id, yesterday(), "PRESENT"]);
    assert.equal(r.result.ok, true);
    assert.equal((await mark(a.id))?.status, "PRESENT");
    assert.equal((await mark(a.id))?.source, "MANUAL");

    const c = await counter.json<{ ok: boolean }>("/api/counter/mark", { type: "set", studentId: b.id, date: yesterday(), status: "P" });
    assert.equal(c.data?.ok, true);
    assert.equal((await mark(b.id))?.status, "PRESENT");
    const back = await counter.json<{ ok: boolean }>("/api/counter/mark", { type: "set", studentId: p.id, date: yesterday(), status: "A" });
    assert.equal(back.data?.ok, true);
    assert.equal((await mark(p.id))?.status, "ABSENT");
  });

  await t.test("stale computers don't hold days up; days without attendance are left alone", async () => {
    const { school, admin, sync } = await setup();
    const a = await student(school.id);
    // No one present yesterday: probably a holiday, so nothing is closed automatically.
    await admin.get("/school/attendance");
    assert.equal(await dayRow(school.id), null);
    assert.equal(await mark(a.id), null);

    const p = await student(school.id);
    const old = randomUUID();
    await sync(old, [], 4);
    await sync(randomUUID(), [{ type: "arrive", studentId: p.id, at: noonYesterday() }]);
    await sys((tx) => tx.counterDevice.update({ where: { id: old }, data: { lastSeenAt: new Date(Date.now() - 10 * DAY) } }));
    await admin.get("/school/attendance");
    assert.equal((await dayRow(school.id))?.status, "FINALIZED");
    assert.equal((await mark(a.id))?.status, "ABSENT");
  });

  await t.test("a counter's final sync closes the day by itself", async () => {
    const { school, sync } = await setup();
    const [p, a] = [await student(school.id), await student(school.id)];
    await sync(randomUUID(), [{ type: "scan", code: qrPayload(p.qrToken), at: noonYesterday() }], 0);
    assert.equal((await dayRow(school.id))?.status, "FINALIZED");
    assert.equal((await mark(a.id))?.source, "AUTO");
  });

  await t.test("no manual close button; today's panel explains when scanning closes; the daily job needs its secret", async () => {
    const { school, admin } = await setup();
    await student(school.id);
    const m = minuteInZone(TZ);
    if (m < 1380) {
      await sys((tx) =>
        tx.schoolSettings.create({ data: { schoolId: school.id, attendanceStartMinute: 0, attendanceEndMinute: Math.min(1400, m + 30), graceMinutes: 0, workingDays: 127 } }),
      );
      const page = (await admin.get("/school/attendance")).text;
      assert.match(page, /Scanning is open until \d{1,2}:\d{2} (AM|PM)/);
      assert.doesNotMatch(page, /Close the day|Reopen day/);
    }
    assert.equal((await new Client().get("/api/cron/daily")).status, 401);
    const wrong = new Client();
    wrong.headers.authorization = "Bearer not-the-secret-at-all";
    assert.equal((await wrong.get("/api/cron/daily")).status, 401);
  });
});
