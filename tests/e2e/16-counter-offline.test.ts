import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Client, Form, makeSchool, sys, testEmail, testPassword, uid } from "./lib";
import { newQrToken, qrPayload } from "../../src/lib/students";
import { dateOnlyToDb, todayInZone } from "../../src/lib/dates";
import { minuteInZone } from "../../src/lib/attendance-window";
import type { ScanResult } from "../../src/lib/scan-types";

const TZ = "Asia/Karachi";
const MIN = 60_000;

type Reply = { ok: boolean; error?: string; results: { id: string; date?: string; result?: ScanResult; error?: string }[]; clockOffsetMs: number };
type Ev = { id: string; type: "scan" | "arrive"; code?: string; studentId?: number; at: string };

async function student(schoolId: number) {
  return sys((tx) => tx.student.create({ data: { schoolId, studentCode: `O-${uid()}`, fullName: `Offline Kid ${uid()}`, qrToken: newQrToken() } }));
}
async function counterFor(school: Awaited<ReturnType<typeof makeSchool>>) {
  const admin = new Client();
  await admin.login(school.admin.email, school.admin.password);
  const login = { email: testEmail("counter"), password: testPassword() };
  await admin.action("/school/counters", "addCounter", [undefined, new Form({ fullName: "Gate", email: login.email, password: login.password })]);
  const c = new Client();
  await c.login(login.email, login.password);
  return { admin, c };
}
const ev = (e: Omit<Ev, "id" | "at"> & { at?: Date; id?: string }): Ev => ({ ...e, id: e.id ?? randomUUID(), at: (e.at ?? new Date()).toISOString() });

test("Counter offline sync (Phase 20)", async (t) => {
  const school = await makeSchool({ timezone: TZ });
  const other = await makeSchool({ timezone: TZ });
  const { admin, c } = await counterFor(school);
  const device = randomUUID();
  const sync = (events: Ev[], opts: { remaining?: number; sentAt?: Date; deviceId?: string; client?: Client } = {}) =>
    (opts.client ?? c).json<Reply>("/api/counter/sync", {
      deviceId: opts.deviceId ?? device,
      deviceName: "Chrome on Windows",
      sentAt: (opts.sentAt ?? new Date()).toISOString(),
      remaining: opts.remaining ?? 0,
      events,
    });
  const today = todayInZone(TZ);

  await t.test("a batch is applied and the device is registered", async () => {
    const s1 = await student(school.id);
    const s2 = await student(school.id);
    const r = await sync([ev({ type: "scan", code: qrPayload(s1.qrToken) }), ev({ type: "arrive", studentId: s2.id })]);
    assert.equal(r.status, 200);
    assert.deepEqual(r.data!.results.map((x) => x.result?.kind), ["ok", "ok"]);
    const d = await sys((tx) => tx.counterDevice.findUniqueOrThrow({ where: { id: device } }));
    assert.equal(d.schoolId, school.id);
    assert.equal(d.pendingCount, 0);
    assert.ok(d.lastSyncedAt, "empty queue reported = synced");
    assert.equal(await sys((tx) => tx.scanEvent.count({ where: { deviceId: device } })), 2);
  });

  await t.test("sending the same scan again changes nothing (idempotent), also at the same moment", async () => {
    const s = await student(school.id);
    const e = ev({ type: "scan", code: qrPayload(s.qrToken) });
    const first = await sync([e]);
    const again = await sync([e]);
    assert.equal(first.data!.results[0].result?.kind, "ok");
    assert.equal(again.data!.results[0].result?.kind, "ok", "the stored outcome is returned again");
    assert.equal(await sys((tx) => tx.scanEvent.count({ where: { id: e.id } })), 1);

    const s2 = await student(school.id);
    const e2 = ev({ type: "scan", code: qrPayload(s2.qrToken) });
    const both = await Promise.all([sync([e2]), sync([e2]), sync([e2])]);
    assert.ok(both.every((b) => b.status === 200));
    assert.equal(await sys((tx) => tx.scanEvent.count({ where: { id: e2.id } })), 1);
    assert.equal(await sys((tx) => tx.attendance.count({ where: { studentId: s2.id } })), 1);
  });

  await t.test("a wrong device clock is corrected", async () => {
    const s = await student(school.id);
    const behind = 2 * 60 * MIN; // device clock is 2 hours slow
    const realArrival = Date.now() - 3 * MIN;
    const r = await sync([ev({ type: "scan", code: qrPayload(s.qrToken), at: new Date(realArrival - behind) })], { sentAt: new Date(Date.now() - behind) });
    assert.ok(Math.abs(r.data!.clockOffsetMs - behind) < 10_000);
    const row = await sys((tx) => tx.scanEvent.findFirstOrThrow({ where: { studentId: s.id } }));
    assert.ok(Math.abs(row.scannedAt.getTime() - realArrival) < 15_000, "stored arrival time is the real one");
  });

  await t.test("a scan made inside the window still counts when it arrives after the window closed", async () => {
    const m = minuteInZone(TZ);
    if (m < 40) return; // needs a window that started and ended earlier today
    const s = await student(school.id);
    await sys((tx) =>
      tx.schoolSettings.upsert({
        where: { schoolId: school.id },
        update: { attendanceStartMinute: 0, attendanceEndMinute: m - 30, graceMinutes: 10, workingDays: 127 },
        create: { schoolId: school.id, attendanceStartMinute: 0, attendanceEndMinute: m - 30, graceMinutes: 10, workingDays: 127 },
      }),
    );
    const late = await sync([ev({ type: "scan", code: qrPayload(s.qrToken), at: new Date(Date.now() - 35 * MIN) })]);
    assert.equal(late.data!.results[0].result?.kind, "ok", "arrival time decides, not sync time");
    const now = await sync([ev({ type: "arrive", studentId: (await student(school.id)).id })]);
    assert.equal(now.data!.results[0].result?.kind, "closed");
    await sys((tx) => tx.schoolSettings.update({ where: { schoolId: school.id }, data: { attendanceStartMinute: null, attendanceEndMinute: null } }));
  });

  await t.test("very old offline scans are not applied", async () => {
    const s = await student(school.id);
    const r = await sync([ev({ type: "scan", code: qrPayload(s.qrToken), at: new Date(Date.now() - 40 * 24 * 60 * MIN) })]);
    assert.equal(r.data!.results[0].result?.kind, "expired");
    assert.equal(await sys((tx) => tx.attendance.count({ where: { studentId: s.id } })), 0);
  });

  await t.test("manual absent made AFTER the arrival stands; made BEFORE it is replaced", async () => {
    const date = dateOnlyToDb(today);
    const kept = await student(school.id);
    const replaced = await student(school.id);
    await sys((tx) =>
      tx.attendance.createMany({
        data: [
          { studentId: kept.id, schoolId: school.id, date, status: "ABSENT", source: "MANUAL", markedAt: new Date() },
          { studentId: replaced.id, schoolId: school.id, date, status: "ABSENT", source: "MANUAL", markedAt: new Date(Date.now() - 20 * MIN) },
        ],
      }),
    );
    const at = new Date(Date.now() - 10 * MIN);
    const r = await sync([ev({ type: "arrive", studentId: kept.id, at }), ev({ type: "arrive", studentId: replaced.id, at })]);
    assert.deepEqual(r.data!.results.map((x) => x.result?.kind), ["conflict", "ok"]);
    const rows = await sys((tx) => tx.attendance.findMany({ where: { studentId: { in: [kept.id, replaced.id] } }, orderBy: { studentId: "asc" } }));
    assert.equal(rows.find((x) => x.studentId === kept.id)?.status, "ABSENT");
    assert.equal(rows.find((x) => x.studentId === replaced.id)?.status, "PRESENT");
  });

  await t.test("an earlier arrival from an offline counter keeps the earliest time", async () => {
    const s = await student(school.id);
    await sync([ev({ type: "arrive", studentId: s.id })]);
    const earlier = new Date(Date.now() - 15 * MIN);
    const r = await sync([ev({ type: "scan", code: qrPayload(s.qrToken), at: earlier })], { deviceId: randomUUID() });
    assert.equal(r.data!.results[0].result?.kind, "duplicate");
    const row = await sys((tx) => tx.attendance.findFirstOrThrow({ where: { studentId: s.id } }));
    assert.ok(Math.abs(row.markedAt.getTime() - earlier.getTime()) < 2000);
  });

  await t.test("a device with scans still waiting is not counted as synced", async () => {
    const id = randomUUID();
    await sync([], { deviceId: id, remaining: 7 });
    const d = await sys((tx) => tx.counterDevice.findUniqueOrThrow({ where: { id } }));
    assert.equal(d.pendingCount, 7);
    assert.equal(d.lastSyncedAt, null);
    await sync([], { deviceId: id, remaining: 0 });
    assert.ok((await sys((tx) => tx.counterDevice.findUniqueOrThrow({ where: { id } }))).lastSyncedAt);
  });

  await t.test("another school's device id and bad requests are refused", async () => {
    const { c: otherCounter } = await counterFor(other);
    const r = await sync([], { client: otherCounter });
    assert.equal(r.status, 409, "device id already registered by School A");
    assert.equal((await sys((tx) => tx.counterDevice.findUniqueOrThrow({ where: { id: device } }))).schoolId, school.id);
    assert.equal((await c.json("/api/counter/sync", { deviceId: "nope", deviceName: "x", sentAt: new Date().toISOString(), remaining: 0, events: [] })).status, 400);
    const many = Array.from({ length: 51 }, () => ev({ type: "arrive", studentId: 1 }));
    assert.equal((await sync(many)).status, 400);
    assert.equal((await new Client().json("/api/counter/sync", {})).status, 401);
    // School B's counter scanning School A's card on its own device: unknown.
    const s = await student(school.id);
    const cross = await sync([ev({ type: "scan", code: qrPayload(s.qrToken) })], { client: otherCounter, deviceId: randomUUID() });
    assert.equal(cross.data!.results[0].result?.kind, "unknown");
  });

  await t.test("the School Admin sees the counter computers; the app can be installed", async () => {
    const page = await admin.get("/school/counters");
    assert.match(page.text, /Counter computers/);
    assert.match(page.text, /Chrome on Windows/);
    const sw = await c.get("/counter-sw.js");
    assert.equal(sw.status, 200);
    assert.match(sw.headers.get("cache-control") ?? "", /no-cache/);
    const manifest = await c.get("/counter.webmanifest");
    assert.equal(JSON.parse(manifest.html).start_url, "/counter");
    assert.match((await c.get("/counter")).html, /counter\.webmanifest/);
  });
});
