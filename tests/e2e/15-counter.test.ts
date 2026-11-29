import { test } from "node:test";
import assert from "node:assert/strict";
import { Client, Form, makeSchool, redirectsTo, sys, testEmail, testPassword, uid } from "./lib";
import { newQrToken, qrPayload } from "../../src/lib/students";
import { addDays, todayInZone } from "../../src/lib/dates";
import type { ScanResult } from "../../src/lib/scan-types";

const TZ = "Asia/Karachi";

async function student(schoolId: number, extra: { status?: "ACTIVE" | "INACTIVE" } = {}) {
  return sys((tx) => tx.student.create({ data: { schoolId, studentCode: `C-${uid()}`, fullName: `Counter Kid ${uid()}`, qrToken: newQrToken(), ...extra } }));
}

type MarkRes = { ok: boolean; date?: string; result?: ScanResult; error?: string };

test("Counter Portal (Phase 19)", async (t) => {
  const school = await makeSchool({ timezone: TZ });
  const other = await makeSchool({ timezone: TZ });
  const admin = new Client();
  await admin.login(school.admin.email, school.admin.password);
  const counterLogin = { email: testEmail("counter"), password: testPassword() };
  const counter = new Client();
  const mine = await student(school.id);
  const theirs = await student(other.id);
  const today = todayInZone(TZ);

  await t.test("a School Admin creates a counter login for their school", async () => {
    const r = await admin.action("/school/counters", "addCounter", [undefined, new Form({ fullName: "Main gate", email: counterLogin.email, password: counterLogin.password })]);
    assert.match(JSON.stringify(r.result), /created/);
    const u = await sys((tx) => tx.user.findUniqueOrThrow({ where: { email: counterLogin.email } }));
    assert.equal(u.role, "COUNTER");
    assert.equal(u.schoolId, school.id);
    const dup = await admin.action("/school/counters", "addCounter", [undefined, new Form({ fullName: "Again", email: counterLogin.email, password: counterLogin.password })]);
    assert.match(JSON.stringify(dup.result), /already used/);
    assert.match((await admin.get("/school/counters")).text, /Main gate/);
  });

  await t.test("the counter signs in to the counter app and cannot open the admin panel", async () => {
    const r = await counter.login(counterLogin.email, counterLogin.password);
    assert.match(r.location ?? "", /\/counter$/);
    assert.equal((await counter.get("/counter")).status, 200);
    assert.ok(redirectsTo(await counter.get("/school"), "/counter"));
    assert.ok(redirectsTo(await counter.get("/school/students"), "/counter"));
    assert.ok(redirectsTo(await counter.get("/super-admin"), "/counter"));
    // And a School Admin is sent back from the counter app.
    assert.ok(redirectsTo(await admin.get("/counter"), "/school"));
  });

  await t.test("the roster contains only the own school's students", async () => {
    const r = await counter.get("/api/counter/bootstrap");
    assert.equal(r.status, 200);
    const d = JSON.parse(r.html) as { school: { id: number }; students: unknown[][] };
    assert.equal(d.school.id, school.id);
    const ids = d.students.map((s) => s[0]);
    assert.ok(ids.includes(mine.id));
    assert.ok(!ids.includes(theirs.id), "other school's student never sent");
    assert.equal((await new Client().get("/api/counter/bootstrap")).status, 401, "signed out = 401, not a redirect");
    assert.equal((await admin.get("/api/counter/bootstrap")).status, 401, "School Admin login is not a counter login");
  });

  await t.test("scanning marks present once; another school's card is unknown", async () => {
    const first = await counter.json<MarkRes>("/api/counter/mark", { type: "scan", code: qrPayload(mine.qrToken) });
    assert.equal(first.data?.result?.kind, "ok");
    assert.equal(first.data?.date, today);
    const again = await counter.json<MarkRes>("/api/counter/mark", { type: "scan", code: qrPayload(mine.qrToken) });
    assert.equal(again.data?.result?.kind, "duplicate");
    const foreign = await counter.json<MarkRes>("/api/counter/mark", { type: "scan", code: qrPayload(theirs.qrToken) });
    assert.equal(foreign.data?.result?.kind, "unknown");
    const junk = await counter.json<MarkRes>("/api/counter/mark", { type: "scan", code: "hello" });
    assert.equal(junk.data?.result?.kind, "invalid");
    const row = await sys((tx) => tx.attendance.findFirstOrThrow({ where: { studentId: mine.id } }));
    assert.equal(row.source, "QR_SCAN");
    assert.equal(await sys((tx) => tx.attendance.count({ where: { studentId: theirs.id } })), 0);
  });

  await t.test("search + Present marks a student without a card", async () => {
    const s = await student(school.id);
    const r = await counter.json<MarkRes>("/api/counter/mark", { type: "arrive", studentId: s.id });
    assert.equal(r.data?.result?.kind, "ok");
    const row = await sys((tx) => tx.attendance.findFirstOrThrow({ where: { studentId: s.id } }));
    assert.equal(row.source, "MANUAL");
    const foreign = await counter.json<MarkRes>("/api/counter/mark", { type: "arrive", studentId: theirs.id });
    assert.equal(foreign.data?.result?.kind, "unknown");
    const inactive = await student(school.id, { status: "INACTIVE" });
    assert.equal((await counter.json<MarkRes>("/api/counter/mark", { type: "arrive", studentId: inactive.id })).data?.result?.kind, "inactive");
  });

  await t.test("register corrections: P, A and clear; never future days or other schools", async () => {
    const s = await student(school.id);
    const yesterday = addDays(today, -1);
    const set = (status: "P" | "A" | null, date = yesterday, studentId = s.id) => counter.json<MarkRes>("/api/counter/mark", { type: "set", studentId, date, status });
    assert.equal((await set("A")).status, 200);
    const read = () => sys((tx) => tx.attendance.findMany({ where: { studentId: s.id } }));
    assert.equal((await read())[0]?.status, "ABSENT");
    await set("P");
    assert.equal((await read())[0]?.status, "PRESENT");
    await set(null);
    assert.equal((await read()).length, 0);
    const future = await set("P", addDays(today, 1));
    assert.equal(future.status, 400);
    assert.match(future.data?.error ?? "", /future/);
    const foreign = await set("P", yesterday, theirs.id);
    assert.equal(foreign.status, 404);
    assert.equal((await set("P", "2026-13-40")).status, 400);
    const old = await set("P", addDays(today, -10));
    assert.equal(old.status, 403, "older days are for the School Admin");
    assert.match(old.data?.error ?? "", /last 7 days/);
    const audit = await sys((tx) => tx.auditLog.count({ where: { schoolId: school.id, action: "attendance.update", entityId: `${s.id}:${yesterday}` } }));
    assert.equal(audit, 3);

    const month = await counter.get(`/api/counter/marks?month=${today.slice(0, 7)}`);
    const marks = (JSON.parse(month.html) as { marks: [number, number, string, string][] }).marks;
    assert.ok(marks.some((m) => m[0] === mine.id && m[1] === Number(today.slice(8)) && m[2] === "P"));
  });

  await t.test("cross-site requests are refused", async () => {
    const r = await counter.json<MarkRes>("/api/counter/mark", { type: "scan", code: qrPayload(mine.qrToken) }, { origin: "https://evil.example" });
    assert.equal(r.status, 403);
    const bad = await counter.json<MarkRes>("/api/counter/mark", { type: "scan", code: qrPayload(mine.qrToken) }, { origin: "null" });
    assert.equal(bad.status, 403);
  });

  await t.test("photos: own school only", async () => {
    assert.equal((await counter.get(`/api/counter/photo/${theirs.id}`)).status, 404);
  });

  await t.test("a counter cannot change students, settings or counter logins", async () => {
    const r = await counter.action("/school/counters", "addCounter", [undefined, new Form({ fullName: "Sneaky", email: testEmail("sneaky"), password: testPassword() })]);
    assert.match(r.redirect ?? "", /\/counter/, "the action sends the counter back to its own app");
    assert.equal(await sys((tx) => tx.user.count({ where: { fullName: "Sneaky" } })), 0);
  });

  await t.test("disabling the counter signs it out; a suspended school's counter cannot sign in", async () => {
    const u = await sys((tx) => tx.user.findUniqueOrThrow({ where: { email: counterLogin.email } }));
    const r = await admin.action("/school/counters", "setCounterActive", [undefined, new Form({ userId: String(u.id), active: "false" })]);
    assert.match(JSON.stringify(r.result), /disabled/);
    assert.equal((await counter.get("/api/counter/bootstrap")).status, 401);
    await admin.action("/school/counters", "setCounterActive", [undefined, new Form({ userId: String(u.id), active: "true" })]);

    // School B's admin can't touch School A's counter.
    const b = new Client();
    await b.login(other.admin.email, other.admin.password);
    const cross = await b.action("/school/counters", "setCounterActive", [undefined, new Form({ userId: String(u.id), active: "false" })]);
    assert.match(JSON.stringify(cross.result), /not found/);

    await sys((tx) => tx.school.update({ where: { id: school.id }, data: { status: "INACTIVE" } }));
    const blocked = await new Client().login(counterLogin.email, counterLogin.password);
    assert.match(blocked.text, /disabled/);
    await sys((tx) => tx.school.update({ where: { id: school.id }, data: { status: "ACTIVE" } }));
  });
});
