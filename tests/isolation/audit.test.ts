/**
 * Backend + security audit (lightweight: straight against the database, no
 * web server, no browser). Covers the logic behind the APIs:
 *
 *   1. Cross-tenant: School A can't read or write School B's data, through
 *      the same functions the scanner, counter API and register use.
 *   2. Subscription expiry: an expired school can still sign in, but can't
 *      add students or mark attendance.
 *   3. Student limit: bulk import / adding stops at the plan limit, also
 *      when two additions happen at the same moment.
 *
 * (Upgrade dates are covered by subscription-dates.test.ts.)
 *
 *   npm run test:isolation
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { cleanup, db, makeSchool, sys, uid } from "../e2e/lib";
import { TenantGuardError, withCounterScope, withSchoolScope } from "../../src/lib/db-scope";
import { readMark, writeMark } from "../../src/lib/attendance-store";
import { markArrival } from "../../src/lib/attendance-marking";
import { PLAN_LIMIT_MESSAGE, StudentLimitError, assertStudentRoom, importFits, studentCapacity } from "../../src/lib/student-limit";
import { PlanInactiveError, assertAttendanceAllowed } from "../../src/lib/plan-access";
import { signInBlock } from "../../src/lib/auth/sign-in-rules";
import { todayInZone } from "../../src/lib/dates";

after(async () => {
  await cleanup();
  await db.$disconnect();
});

const kid = (schoolId: number, name: string, status: "ACTIVE" | "INACTIVE" = "ACTIVE") =>
  sys((tx) => tx.student.create({ data: { schoolId, studentCode: `AUD-${uid()}`, fullName: name, status, qrToken: randomBytes(16).toString("base64url") } }));

const arrive = (schoolId: number, by: { qrToken: string } | { studentId: number }, scope: "school" | "counter" = "counter") =>
  (scope === "counter" ? withCounterScope : withSchoolScope)(db, schoolId, (tx) =>
    markArrival(tx, { schoolId, timezone: "Asia/Karachi", by, source: "QR_SCAN", markedById: null, who: scope === "counter" ? "counter" : "admin" }),
  );

/** Expects the operation to be refused (database error or the app's tenant guard). */
async function refused(label: string, fn: () => Promise<unknown>) {
  let threw = false;
  try {
    await fn();
  } catch {
    threw = true;
  }
  assert.ok(threw, `${label} must be refused`);
}

test("audit: cross-tenant reads and writes", async (t) => {
  const A = await makeSchool();
  const B = await makeSchool();
  const a1 = await kid(A.id, "Alpha One");
  const b1 = await kid(B.id, "Bravo One");
  const today = todayInZone("Asia/Karachi");

  await t.test("counter / scanner of School A: B's card and B's student id are unknown, nothing is written", async () => {
    assert.equal((await arrive(A.id, { qrToken: b1.qrToken })).kind, "unknown");
    assert.equal((await arrive(A.id, { studentId: b1.id })).kind, "unknown");
    assert.equal((await arrive(A.id, { studentId: b1.id }, "school")).kind, "unknown");
    assert.equal(await sys((tx) => tx.attendanceMonth.count({ where: { studentId: b1.id } })), 0);
    // Their own student works normally.
    assert.equal((await arrive(A.id, { qrToken: a1.qrToken })).kind, "ok");
  });

  await t.test("register writes: A can't set or read a mark for B's student", async () => {
    const mark = { status: "PRESENT" as const, source: "MANUAL" as const, markedAt: new Date(), markedById: null };
    await refused("A writing B's student under A's id", () => withSchoolScope(db, A.id, (tx) => writeMark(tx, A.id, b1.id, today, mark)));
    await refused("A writing under B's school id", () => withSchoolScope(db, A.id, (tx) => writeMark(tx, B.id, b1.id, today, mark)));
    await refused("A's counter writing under B's school id", () => withCounterScope(db, A.id, (tx) => writeMark(tx, B.id, b1.id, today, mark)));
    await sys((tx) => writeMark(tx, B.id, b1.id, today, mark));
    assert.equal(await withSchoolScope(db, A.id, (tx) => readMark(tx, B.id, b1.id, today)), null, "A can't read B's mark");
    assert.equal(await withCounterScope(db, A.id, (tx) => readMark(tx, B.id, b1.id, today)), null);
  });

  await t.test("students, classes, logins: A can't change or create anything for B", async () => {
    const n = await withSchoolScope(db, A.id, async (tx) => ({
      update: (await tx.student.updateMany({ where: { id: b1.id }, data: { fullName: "Hacked" } })).count,
      del: (await tx.student.deleteMany({ where: { schoolId: B.id } })).count,
      users: await tx.user.count({ where: { schoolId: B.id } }),
    }));
    assert.deepEqual(n, { update: 0, del: 0, users: 0 });
    await assert.rejects(withSchoolScope(db, A.id, (tx) => tx.classGroup.create({ data: { schoolId: B.id, name: `X-${uid()}`, grade: "X" } })), TenantGuardError);
    await assert.rejects(
      withSchoolScope(db, A.id, (tx) => tx.student.update({ where: { id: a1.id }, data: { schoolId: B.id } })),
      TenantGuardError,
      "moving a student to another school",
    );
    await refused("A creating a School Admin login in B", () =>
      withSchoolScope(db, A.id, (tx) => tx.user.create({ data: { role: "SCHOOL_ADMIN", schoolId: B.id, email: `x-${uid()}@e2e.test`, fullName: "X", passwordHash: "x" } })),
    );
    const still = await sys((tx) => tx.student.findUniqueOrThrow({ where: { id: b1.id } }));
    assert.equal(still.fullName, "Bravo One");
    assert.equal(still.schoolId, B.id);
  });

  await t.test("billing: A can't see or create B's subscriptions, payments or requests", async () => {
    const seen = await withSchoolScope(db, A.id, async (tx) => ({
      subs: await tx.subscription.count({ where: { schoolId: B.id } }),
      payments: await tx.payment.count({ where: { schoolId: B.id } }),
      requests: await tx.subscriptionRequest.count({ where: { schoolId: B.id } }),
    }));
    assert.deepEqual(seen, { subs: 0, payments: 0, requests: 0 });
    // A School Admin can't give their own school a subscription either (only the platform can).
    const plan = await sys((tx) => tx.subscription.findFirstOrThrow({ where: { schoolId: A.id } }));
    await refused("A creating its own subscription", () =>
      withSchoolScope(db, A.id, (tx) =>
        tx.subscription.create({
          data: { schoolId: A.id, planId: plan.planId, status: "ACTIVE", storageLimitBytes: BigInt(1), priceMinor: 0, currency: "PKR", startsAt: new Date(), endsAt: new Date(Date.now() + 9e9) },
        }),
      ),
    );
    await refused("A extending its own subscription", () => withSchoolScope(db, A.id, (tx) => tx.$executeRaw`UPDATE subscriptions SET ends_at = now() + interval '10 years' WHERE school_id = ${A.id}`.then((n) => {
      if (n === 0) throw new Error("no rows changed");
    })));
  });
});

test("audit: expired subscription", async (t) => {
  const S = await makeSchool();
  const k = await kid(S.id, "Expired Kid");
  await sys((tx) => tx.subscription.updateMany({ where: { schoolId: S.id }, data: { endsAt: new Date(Date.now() - 60_000) } }));
  const admin = await sys((tx) => tx.user.findFirstOrThrow({ where: { schoolId: S.id }, select: { role: true, isActive: true, school: { select: { status: true } } } }));

  await t.test("the School Admin can still sign in (expiry never switches the school or login off)", async () => {
    assert.equal(admin.school?.status, "ACTIVE");
    assert.equal(signInBlock(admin), null);
    // The only things that block sign-in:
    assert.equal(signInBlock({ ...admin, isActive: false }), "user_inactive");
    assert.equal(signInBlock({ ...admin, school: { status: "INACTIVE" } }), "school_inactive");
    assert.equal(signInBlock({ role: "SUPER_ADMIN", isActive: true, school: null }), null);
  });

  await t.test("adding one student or importing is refused", async () => {
    await assert.rejects(withSchoolScope(db, S.id, (tx) => assertStudentRoom(tx, S.id, 1)), (e) => e instanceof StudentLimitError && /expired/i.test(e.message));
    const c = await withSchoolScope(db, S.id, (tx) => studentCapacity(tx, S.id));
    assert.equal(c.level, "expired");
    assert.equal(importFits(c, 1), false, "import with new students");
    assert.equal(importFits(c, 0), true, "update-only import (adds nobody) is allowed, like editing a student");
  });

  await t.test("scanning is refused at the counter and the School Admin scanner; register edits too", async () => {
    assert.equal((await arrive(S.id, { qrToken: k.qrToken })).kind, "suspended");
    assert.equal((await arrive(S.id, { qrToken: k.qrToken }, "school")).kind, "suspended");
    await assert.rejects(withSchoolScope(db, S.id, (tx) => assertAttendanceAllowed(tx, S.id, "admin")), PlanInactiveError);
    await assert.rejects(withCounterScope(db, S.id, (tx) => assertAttendanceAllowed(tx, S.id, "counter")), PlanInactiveError);
    assert.equal(await sys((tx) => tx.attendanceMonth.count({ where: { studentId: k.id } })), 0, "nothing marked");
  });

  await t.test("a subscription that has not started yet does not count either", async () => {
    await sys((tx) => tx.subscription.updateMany({ where: { schoolId: S.id }, data: { startsAt: new Date(Date.now() + 86400_000), endsAt: new Date(Date.now() + 40 * 86400_000) } }));
    assert.equal((await arrive(S.id, { qrToken: k.qrToken })).kind, "suspended");
  });
});

test("audit: student limit", async (t) => {
  const S = await makeSchool();
  await sys((tx) => tx.subscription.updateMany({ where: { schoolId: S.id }, data: { studentLimit: 5 } }));
  for (let i = 0; i < 3; i++) await kid(S.id, `Kid ${i}`);
  await kid(S.id, "Left school", "INACTIVE");
  const cap = () => withSchoolScope(db, S.id, (tx) => studentCapacity(tx, S.id));

  await t.test("inactive students don't count; an import that would pass the limit is refused as a whole", async () => {
    const c = await cap();
    assert.deepEqual([c.limit, c.active, c.remaining], [5, 3, 2]);
    assert.equal(importFits(c, 2), true);
    assert.equal(importFits(c, 3), false);
    await assert.rejects(withSchoolScope(db, S.id, (tx) => assertStudentRoom(tx, S.id, 3)), (e) => e instanceof StudentLimitError && e.message.startsWith(PLAN_LIMIT_MESSAGE));
  });

  await t.test("two additions at the same moment can't both take the last place", async () => {
    await kid(S.id, "Kid 4"); // 4 of 5: one place left
    const addOne = (name: string) =>
      withSchoolScope(db, S.id, async (tx) => {
        await assertStudentRoom(tx, S.id, 1);
        await new Promise((r) => setTimeout(r, 150)); // widen the race window
        await tx.student.create({ data: { schoolId: S.id, studentCode: `AUD-${uid()}`, fullName: name, qrToken: randomBytes(16).toString("base64url") } });
      });
    const results = await Promise.allSettled([addOne("Racer 1"), addOne("Racer 2")]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "exactly one gets in");
    assert.ok(results.some((r) => r.status === "rejected" && r.reason instanceof StudentLimitError));
    assert.equal((await cap()).active, 5);
  });

  await t.test("at or over the limit (e.g. after a downgrade): no new students, but update-only imports still work", async () => {
    await kid(S.id, "Over limit"); // 6 of 5, e.g. after moving to a smaller plan
    const c = await cap();
    assert.equal(c.level, "full");
    assert.equal(importFits(c, 1), false);
    assert.equal(importFits(c, 0), true);
    await assert.rejects(withSchoolScope(db, S.id, (tx) => assertStudentRoom(tx, S.id, 1)), StudentLimitError);
  });
});
