import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Client, Form, makeSchool, sys, testEmail, testPassword, uid } from "./lib";
import { newQrToken, qrPayload } from "../../src/lib/students";
import { addDays, dateOnlyToDb, startOfDayInZone, todayInZone } from "../../src/lib/dates";
import { minuteInZone } from "../../src/lib/attendance-window";

/*
 * Closing days (Phase 21). Uses YESTERDAY with no time window, so the day
 * is always closed (at midnight) whatever time the tests run.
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
const mark = (studentId: number, date = yesterday()) => sys((tx) => tx.attendance.findUnique({ where: { studentId_date: { studentId, date: dateOnlyToDb(date) } } }));

test("Closing days: sync-aware absent finalization (Phase 21)", async (t) => {
  await t.test("a day waits for every counter computer, then closes by itself", async () => {
    const { school, admin, sync } = await setup();
    const [present, absent1, absent2] = [await student(school.id), await student(school.id), await student(school.id)];
    const inactive = await student(school.id, { status: "INACTIVE" });
    const newcomer = await student(school.id, { createdAt: new Date() });
    const gate = randomUUID();
    const office = randomUUID();

    // The office computer still holds 3 scans: the day must wait.
    await sync(office, [], 3);
    await sync(gate, [{ type: "scan", code: qrPayload(present.qrToken), at: noonYesterday() }]);
    await admin.get("/school/attendance");
    assert.equal(await dayRow(school.id), null, "not closed while a computer is waiting");
    assert.equal(await mark(absent1.id), null);

    // It reports in: now the day closes on the next check.
    await sync(office, [], 0);
    await admin.get("/school/attendance");
    const row = await dayRow(school.id);
    assert.equal(row?.status, "FINALIZED");
    assert.equal(row?.finalizedById, null, "closed automatically");
    assert.equal(row?.absentCount, 2);
    for (const s of [absent1, absent2]) {
      const m = await mark(s.id);
      assert.equal(m?.status, "ABSENT");
      assert.equal(m?.source, "AUTO");
    }
    assert.equal((await mark(present.id))?.status, "PRESENT");
    assert.equal(await mark(inactive.id), null, "inactive students are not marked");
    assert.equal(await mark(newcomer.id), null, "students added after the day are not marked");

    // A scan made inside the window, delivered late by another computer, wins over the automatic absent.
    const late = await sync(randomUUID(), [{ type: "arrive", studentId: absent1.id, at: new Date(noonYesterday().getTime() - 2 * 3600_000) }]);
    assert.equal(late.data!.results[0].result?.kind, "ok");
    assert.equal((await mark(absent1.id))?.status, "PRESENT");
  });

  await t.test("reopen removes only automatic absents; closing by hand works again", async () => {
    const { school, admin, sync } = await setup();
    const [p, a, manual] = [await student(school.id), await student(school.id), await student(school.id)];
    await sys((tx) => tx.attendance.create({ data: { studentId: manual.id, schoolId: school.id, date: dateOnlyToDb(yesterday()), status: "ABSENT", source: "MANUAL" } }));
    await sync(randomUUID(), [{ type: "arrive", studentId: p.id, at: noonYesterday() }]);
    await admin.get("/school/attendance");
    assert.equal((await mark(a.id))?.source, "AUTO");

    const r = await admin.action("/school/attendance", "reopenDayAction", [undefined, new Form({ date: yesterday() })]);
    assert.match(JSON.stringify(r.result), /1 automatic absent mark removed/);
    assert.equal(await mark(a.id), null);
    assert.equal((await mark(manual.id))?.source, "MANUAL", "manual marks stay");
    assert.equal((await dayRow(school.id))?.status, "REOPENED");
    await admin.get("/school/attendance");
    assert.equal((await dayRow(school.id))?.status, "REOPENED", "a reopened day is not closed again automatically");

    const c = await admin.action("/school/attendance", "closeDay", [undefined, new Form({ date: yesterday() })]);
    assert.match(JSON.stringify(c.result), /1 student marked absent/);
    const row = await dayRow(school.id);
    assert.equal(row?.status, "FINALIZED");
    assert.ok(row?.finalizedById, "closed by the admin");
    assert.equal((await mark(a.id))?.status, "ABSENT");
    const again = await admin.action("/school/attendance", "closeDay", [undefined, new Form({ date: yesterday() })]);
    assert.match(JSON.stringify(again.result), /already closed/);
  });

  await t.test("an admin can close a day while computers are waiting (recorded as forced)", async () => {
    const { school, admin, sync } = await setup();
    const [p, a] = [await student(school.id), await student(school.id)];
    const offline = randomUUID();
    await sync(offline, [], 5);
    await sync(randomUUID(), [{ type: "arrive", studentId: p.id, at: noonYesterday() }]);
    await admin.get("/school/attendance");
    assert.equal(await dayRow(school.id), null);
    const r = await admin.action("/school/attendance", "closeDay", [undefined, new Form({ date: yesterday() })]);
    assert.match(JSON.stringify(r.result), /Day closed/);
    const row = await dayRow(school.id);
    assert.equal(row?.forced, true);
    assert.match(JSON.stringify(row?.waitingDevices), /Gate PC/);
    assert.equal((await mark(a.id))?.status, "ABSENT");
  });

  await t.test("stale and retired computers don't hold days up; days without attendance are left alone", async () => {
    const { school, admin, sync } = await setup();
    const a = await student(school.id);
    // No one present yesterday: probably a holiday, so nothing is closed automatically.
    await admin.get("/school/attendance");
    assert.equal(await dayRow(school.id), null);
    assert.equal(await mark(a.id), null);

    const p = await student(school.id);
    const old = randomUUID();
    const retired = randomUUID();
    await sync(old, [], 4);
    await sync(retired, [], 2);
    await sync(randomUUID(), [{ type: "arrive", studentId: p.id, at: noonYesterday() }]);
    await sys((tx) => tx.counterDevice.update({ where: { id: old }, data: { lastSeenAt: new Date(Date.now() - 10 * DAY) } }));
    const page = await admin.get("/school/counters");
    assert.match(page.text, /2 waiting/);
    const ret = await admin.action("/school/counters", "setDeviceActive", [undefined, new Form({ deviceId: retired, active: "false" })]);
    assert.match(JSON.stringify(ret.result), /retired/);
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

  await t.test("today's panel explains when attendance closes; the daily job needs its secret", async () => {
    const { school, admin } = await setup();
    await student(school.id);
    const m = minuteInZone(TZ);
    if (m < 1380) {
      await sys((tx) =>
        tx.schoolSettings.create({ data: { schoolId: school.id, attendanceStartMinute: 0, attendanceEndMinute: Math.min(1400, m + 30), graceMinutes: 0, workingDays: 127 } }),
      );
      assert.match((await admin.get("/school/attendance")).text, /Attendance closes at/);
    }
    assert.equal((await new Client().get("/api/cron/finalize")).status, 401);
    const wrong = new Client();
    wrong.headers.authorization = "Bearer not-the-secret-at-all";
    assert.equal((await wrong.get("/api/cron/finalize")).status, 401);
  });
});
