/**
 * Tenant isolation + monthly attendance storage + subscription rules.
 *
 * Runs straight against the database (no web server, no build), so it is
 * light enough for a small laptop:
 *
 *   npm run test:isolation
 *
 * Uses the same e2e test markers and removes all its data at the end.
 *
 * It checks the TWO walls between schools separately:
 *   1. the database (Row-Level Security via app_enter_scope), and
 *   2. the app (the tenant guard adds school_id to every query) - tested
 *      with Row-Level Security deliberately widened, which is exactly the
 *      situation that leaked data on Neon (an owner role that bypasses RLS).
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { cleanup, db, makeSchool, sys, uid } from "../e2e/lib";
import { TenantGuardError, withCounterScope, withPlatformScope, withSchoolScope, type Tx } from "../../src/lib/db-scope";
import {
  addMarkIfEmpty,
  countSchoolMarks,
  dayCounts,
  latestArrivals,
  markUnmarkedAbsent,
  monthMarks,
  presentPerDay,
  readMark,
  removeAutoAbsents,
  studentHistory,
  writeMark,
} from "../../src/lib/attendance-store";
import { PlanInactiveError, assertAttendanceAllowed, planAccess } from "../../src/lib/plan-access";

after(async () => {
  await cleanup();
  await db.$disconnect();
});

const kid = (schoolId: number, name: string) =>
  sys((tx) => tx.student.create({ data: { schoolId, studentCode: `ISO-${uid()}`, fullName: name, qrToken: randomBytes(16).toString("base64url") } }));

/** Inside a school scope: widen Row-Level Security to the whole platform, so only the app's own guard still filters. */
const withoutRls = (tx: Tx) => tx.$executeRaw`SELECT set_config('app.role', 'system', true)`;

test("tenant isolation", async (t) => {
  const A = await makeSchool();
  const B = await makeSchool();
  const a1 = await kid(A.id, "Alpha One");
  const a2 = await kid(A.id, "Alpha Two");
  const b1 = await kid(B.id, "Bravo One");
  const day = "2026-11-10";
  await sys(async (tx) => {
    await addMarkIfEmpty(tx, A.id, a1.id, day, { status: "PRESENT", source: "QR_SCAN", markedAt: new Date(), markedById: null });
    await addMarkIfEmpty(tx, B.id, b1.id, day, { status: "PRESENT", source: "QR_SCAN", markedAt: new Date(), markedById: null });
    await tx.notification.create({ data: { schoolId: B.id, title: "For B only", body: "secret" } });
  });

  await t.test("wall 1+2: a School Admin sees only their own school", async () => {
    const seen = await withSchoolScope(db, A.id, async (tx) => ({
      students: await tx.student.findMany({ select: { schoolId: true } }),
      months: await tx.attendanceMonth.findMany({ select: { schoolId: true } }),
      schools: await tx.school.findMany({ select: { id: true } }),
      foreign: await tx.student.findUnique({ where: { id: b1.id } }),
    }));
    assert.equal(seen.students.length, 2);
    assert.ok(seen.students.every((s) => s.schoolId === A.id));
    assert.ok(seen.months.every((m) => m.schoolId === A.id));
    assert.deepEqual(seen.schools, [{ id: A.id }]);
    assert.equal(seen.foreign, null);
  });

  await t.test("wall 2 alone: with Row-Level Security bypassed, the app still filters by school", async () => {
    const r = await withSchoolScope(db, A.id, async (tx) => {
      await withoutRls(tx);
      return {
        students: await tx.student.findMany({ select: { schoolId: true } }),
        count: await tx.student.count(),
        byId: await tx.student.findUnique({ where: { id: b1.id } }),
        byFirst: await tx.student.findFirst({ where: { id: b1.id } }),
        months: await tx.attendanceMonth.findMany({ select: { schoolId: true } }),
        grouped: await tx.student.groupBy({ by: ["schoolId"], _count: { _all: true } }),
        schools: await tx.school.findMany({ select: { id: true } }),
        rename: await tx.student.updateMany({ where: { id: b1.id }, data: { fullName: "Hacked" } }),
        remove: await tx.attendanceMonth.deleteMany({ where: { studentId: b1.id } }),
        notes: await tx.notification.findMany({ where: { title: "For B only" } }),
      };
    });
    assert.ok(r.students.length >= 2 && r.students.every((s) => s.schoolId === A.id), "only School A students");
    assert.equal(r.count, 2);
    assert.equal(r.byId, null, "School B student by id: not found");
    assert.equal(r.byFirst, null);
    assert.ok(r.months.every((m) => m.schoolId === A.id));
    assert.deepEqual(r.grouped.map((g) => g.schoolId), [A.id]);
    assert.deepEqual(r.schools, [{ id: A.id }]);
    assert.equal(r.rename.count, 0, "cannot rename a School B student");
    assert.equal(r.remove.count, 0, "cannot delete School B attendance");
    assert.equal(r.notes.length, 0, "cannot read School B's messages");
    const still = await sys((tx) => tx.student.findUniqueOrThrow({ where: { id: b1.id } }));
    assert.equal(still.fullName, "Bravo One");
  });

  await t.test("wall 2 alone: writes for another school are refused", async () => {
    await assert.rejects(
      withSchoolScope(db, A.id, async (tx) => {
        await withoutRls(tx);
        await tx.student.create({ data: { schoolId: B.id, studentCode: `X-${uid()}`, fullName: "Planted", qrToken: randomBytes(16).toString("base64url") } });
      }),
      TenantGuardError,
    );
    await assert.rejects(
      withSchoolScope(db, A.id, async (tx) => {
        await withoutRls(tx);
        await tx.student.update({ where: { id: a1.id }, data: { schoolId: B.id } });
      }),
      TenantGuardError,
    );
    await assert.rejects(
      withCounterScope(db, A.id, async (tx) => {
        await withoutRls(tx);
        await tx.attendanceMonth.createMany({ data: [{ schoolId: B.id, studentId: b1.id, month: "2026-01" }] });
      }),
      TenantGuardError,
    );
  });

  await t.test("bulk import style createMany always uses the admin's school", async () => {
    const n = await withSchoolScope(db, A.id, (tx) =>
      tx.student.createMany({ data: [{ schoolId: A.id, studentCode: `IMP-${uid()}`, fullName: "Imported", qrToken: randomBytes(16).toString("base64url") }] }),
    );
    assert.equal(n.count, 1);
    await assert.rejects(
      withSchoolScope(db, A.id, (tx) =>
        tx.student.createMany({ data: [{ schoolId: B.id, studentCode: `IMP-${uid()}`, fullName: "Leaked", qrToken: randomBytes(16).toString("base64url") }] }),
      ),
    );
  });

  await t.test("counter scope: own school only", async () => {
    const r = await withCounterScope(db, B.id, async (tx) => ({
      students: await tx.student.findMany({ select: { schoolId: true } }),
      marks: await monthMarks(tx, B.id, "2026-11"),
      foreignMarks: await monthMarks(tx, A.id, "2026-11"),
    }));
    assert.ok(r.students.length >= 1 && r.students.every((s) => s.schoolId === B.id));
    assert.equal(r.marks.size, 1);
    assert.equal(r.foreignMarks.size, 0, "the counter of School B cannot read School A's month");
  });

  await t.test("Super Admin sees every school", async () => {
    const ids = await withPlatformScope(db, (tx) => tx.student.findMany({ where: { id: { in: [a1.id, a2.id, b1.id] } }, select: { schoolId: true } }));
    assert.deepEqual(new Set(ids.map((s) => s.schoolId)), new Set([A.id, B.id]));
  });
});

test("attendance stored by month", async (t) => {
  const S = await makeSchool();
  const x = await kid(S.id, "Xavier");
  const y = await kid(S.id, "Yusuf");
  const z = await kid(S.id, "Zara");
  const run = <T>(fn: (tx: Tx) => Promise<T>) => withSchoolScope(db, S.id, fn);
  const at = (iso: string) => new Date(iso);

  await t.test("one row per student per month; one mark per day", async () => {
    assert.equal(await run((tx) => addMarkIfEmpty(tx, S.id, x.id, "2026-11-03", { status: "PRESENT", source: "QR_SCAN", markedAt: at("2026-11-03T03:05:00Z"), markedById: null })), true);
    assert.equal(await run((tx) => addMarkIfEmpty(tx, S.id, x.id, "2026-11-03", { status: "PRESENT", source: "MANUAL", markedAt: new Date(), markedById: null })), false, "second mark same day refused");
    await run((tx) => addMarkIfEmpty(tx, S.id, x.id, "2026-11-04", { status: "PRESENT", source: "QR_SCAN", markedAt: at("2026-11-04T03:00:00Z"), markedById: null }));
    await run((tx) => addMarkIfEmpty(tx, S.id, x.id, "2026-12-01", { status: "PRESENT", source: "QR_SCAN", markedAt: at("2026-12-01T03:00:00Z"), markedById: null }));
    const rows = await sys((tx) => tx.attendanceMonth.findMany({ where: { studentId: x.id }, orderBy: { month: "asc" } }));
    assert.deepEqual(rows.map((r) => r.month), ["2026-11", "2026-12"]);
    assert.deepEqual(rows[0].daysData, { "3": "P", "4": "P" });
    const m = await run((tx) => readMark(tx, S.id, x.id, "2026-11-03"));
    assert.equal(m?.status, "PRESENT");
    assert.equal(m?.source, "QR_SCAN");
    assert.equal(m?.markedAt.toISOString(), "2026-11-03T03:05:00.000Z");
  });

  await t.test("set, change and clear one day; an empty month row is removed", async () => {
    await run((tx) => writeMark(tx, S.id, y.id, "2026-11-03", { status: "ABSENT", source: "MANUAL", markedAt: new Date(), markedById: null }));
    assert.equal((await run((tx) => readMark(tx, S.id, y.id, "2026-11-03", { lock: true })))?.status, "ABSENT");
    await run((tx) => writeMark(tx, S.id, y.id, "2026-11-03", { status: "PRESENT", source: "MANUAL", markedAt: new Date(), markedById: null }));
    assert.equal((await run((tx) => readMark(tx, S.id, y.id, "2026-11-03")))?.status, "PRESENT");
    await run((tx) => writeMark(tx, S.id, y.id, "2026-11-03", null));
    assert.equal(await run((tx) => readMark(tx, S.id, y.id, "2026-11-03")), null);
    assert.equal(await sys((tx) => tx.attendanceMonth.count({ where: { studentId: y.id } })), 0);
  });

  await t.test("closing a day: unmarked students become absent (auto); reopening removes only those", async () => {
    const marked = await run((tx) => markUnmarkedAbsent(tx, { schoolId: S.id, date: "2026-11-03", byUserId: null }));
    assert.equal(marked, 2, "Yusuf and Zara (Xavier was present)");
    assert.equal(await run((tx) => markUnmarkedAbsent(tx, { schoolId: S.id, date: "2026-11-03", byUserId: null })), 0, "second time: nothing to do");
    assert.equal((await run((tx) => readMark(tx, S.id, x.id, "2026-11-03")))?.status, "PRESENT", "the scan is kept");
    assert.equal((await run((tx) => readMark(tx, S.id, z.id, "2026-11-03")))?.source, "AUTO");
    await run((tx) => writeMark(tx, S.id, y.id, "2026-11-03", { status: "ABSENT", source: "MANUAL", markedAt: new Date(), markedById: null }));
    assert.equal(await run((tx) => removeAutoAbsents(tx, S.id, "2026-11-03")), 1, "only Zara's automatic absent");
    assert.equal((await run((tx) => readMark(tx, S.id, y.id, "2026-11-03")))?.source, "MANUAL", "manual mark stays");
    assert.equal(await run((tx) => readMark(tx, S.id, z.id, "2026-11-03")), null);
  });

  await t.test("reports read the JSON days", async () => {
    assert.deepEqual(await run((tx) => dayCounts(tx, S.id, "2026-11-03")), { present: 1, absent: 1 });
    const perDay = await run((tx) => presentPerDay(tx, S.id, "2026-11-01", "2026-12-31"));
    assert.deepEqual(Object.fromEntries(perDay), { "2026-11-03": 1, "2026-11-04": 1, "2026-12-01": 1 });
    const latest = await run((tx) => latestArrivals(tx, S.id, "2026-11-03", 5));
    assert.deepEqual(latest.map((l) => l.studentId), [x.id]);
    const hist = await run((tx) => studentHistory(tx, S.id, x.id));
    assert.deepEqual(hist.map((h) => h.date), ["2026-12-01", "2026-11-04", "2026-11-03"]);
    assert.equal(await sys((tx) => countSchoolMarks(tx, S.id)), 4);
  });
});

test("subscription rules", async (t) => {
  await t.test("expired subscription: no attendance", async () => {
    const S = await makeSchool();
    await sys((tx) => tx.subscription.updateMany({ where: { schoolId: S.id }, data: { endsAt: new Date(Date.now() - 60_000) } }));
    const access = await withSchoolScope(db, S.id, (tx) => planAccess(tx, S.id));
    assert.equal(access.active, false);
    assert.ok(access.lastEndedAt);
    await assert.rejects(
      withSchoolScope(db, S.id, (tx) => assertAttendanceAllowed(tx, S.id, "admin")),
      (e: unknown) => e instanceof PlanInactiveError && /expired/.test(e.message),
    );
  });

  await t.test("never had a plan: no attendance", async () => {
    const S = await makeSchool({ plan: false });
    await assert.rejects(withCounterScope(db, S.id, (tx) => assertAttendanceAllowed(tx, S.id, "counter")), PlanInactiveError);
  });

  await t.test("current subscription: attendance allowed (School Admin and counter)", async () => {
    const S = await makeSchool();
    await withSchoolScope(db, S.id, (tx) => assertAttendanceAllowed(tx, S.id, "admin"));
    await withCounterScope(db, S.id, (tx) => assertAttendanceAllowed(tx, S.id, "counter"));
    const other = await makeSchool({ plan: false });
    // A counter of a school without a plan cannot borrow another school's subscription.
    await assert.rejects(withCounterScope(db, other.id, (tx) => assertAttendanceAllowed(tx, other.id, "counter")), PlanInactiveError);
    const seen = await withCounterScope(db, other.id, (tx) => tx.subscription.count());
    assert.equal(seen, 0);
  });
});
