import { test } from "node:test";
import assert from "node:assert/strict";
import { Client, Form, makeSchool, makeSuperAdmin, redirectsTo, sys, uid } from "./lib";
import { newQrToken } from "../../src/lib/students";

type DemoState = { ok?: boolean; message?: string; error?: string; logins?: { schoolId: number; name: string; admin: { email: string; password: string }; counter: { email: string; password: string } } };

test("Demo data (Phase 23)", async (t) => {
  const sa = await makeSuperAdmin();
  const s = new Client();
  await s.login(sa.email, sa.password);
  const real = await makeSchool({});
  const realStudent = await sys((tx) => tx.student.create({ data: { schoolId: real.id, studentCode: `R-${uid()}`, fullName: "Real Kid", qrToken: newQrToken() } }));
  let logins: DemoState["logins"];

  try {
    await t.test("the Super Admin creates a complete demo school", async () => {
      const r = await s.action<DemoState>("/super-admin/demo", "createDemo", [undefined, new Form({ students: "60" })]);
      assert.equal(r.result?.ok, true, JSON.stringify(r.result));
      logins = r.result!.logins!;
      assert.match(logins.admin.password, /^Demo-/);
      const school = await sys((tx) => tx.school.findUniqueOrThrow({ where: { id: logins!.schoolId }, include: { _count: { select: { students: true, classGroups: true, teachers: true, attendance: true, attendanceDays: true } } } }));
      assert.equal(school.isDemo, true);
      assert.equal(school._count.students, 60);
      assert.equal(school._count.classGroups, 16);
      assert.equal(school._count.teachers, 8);
      assert.equal(school._count.attendance, 60 * 20);
      assert.equal(school._count.attendanceDays, 20);
      const plan = await sys((tx) => tx.plan.findFirstOrThrow({ where: { isDemo: true } }));
      assert.equal(plan.isActive, false, "hidden from the price list");
      assert.doesNotMatch((await new Client().get("/pricing")).text, /Demo plan/);
      assert.match((await s.get("/super-admin/schools")).text, /Demo/);
      assert.match((await s.get("/super-admin/demo")).text, new RegExp(logins.admin.email.replace(/\./g, "\\.")));
      // The password is stored only as a hash.
      const admin = await sys((tx) => tx.user.findUniqueOrThrow({ where: { email: logins!.admin.email } }));
      assert.ok(!admin.passwordHash.includes(logins.admin.password));
    });

    await t.test("its logins work like a real school's", async () => {
      const a = new Client();
      assert.match((await a.login(logins!.admin.email, logins!.admin.password)).location ?? "", /\/school$/);
      const dash = await a.get("/school");
      assert.match(dash.text, /Present today/);
      const reg = await a.get("/school/attendance");
      assert.match(reg.text, /GR-1001|Grade 1/);
      const c = new Client();
      assert.match((await c.login(logins!.counter.email, logins!.counter.password)).location ?? "", /\/counter$/);
      const boot = JSON.parse((await c.get("/api/counter/bootstrap")).html) as { students: unknown[] };
      assert.equal(boot.students.length, 60);
    });

    await t.test("only the Super Admin can create or remove demo data", async () => {
      const a = new Client();
      await a.login(real.admin.email, real.admin.password);
      assert.ok(redirectsTo(await a.get("/super-admin/demo"), "/school"));
      const r = await a.action("/super-admin/demo", "removeDemo", []);
      assert.ok(r.redirect?.includes("/school"));
      assert.equal(await sys((tx) => tx.school.count({ where: { id: logins!.schoolId } })), 1);
    });

    await t.test("removing demo data deletes every demo row and nothing else", async () => {
      const r = await s.action<DemoState>("/super-admin/demo", "removeDemo", []);
      assert.match(r.result?.message ?? "", /Removed \d+ demo school/);
      const id = logins!.schoolId;
      const left = await sys(async (tx) => ({
        schools: await tx.school.count({ where: { isDemo: true } }),
        students: await tx.student.count({ where: { schoolId: id } }),
        attendance: await tx.attendance.count({ where: { schoolId: id } }),
        users: await tx.user.count({ where: { email: { in: [logins!.admin.email, logins!.counter.email] } } }),
        audit: await tx.auditLog.count({ where: { schoolId: id } }),
        plans: await tx.plan.count({ where: { isDemo: true } }),
      }));
      assert.deepEqual(left, { schools: 0, students: 0, attendance: 0, users: 0, audit: 0, plans: 0 });
      assert.ok(await sys((tx) => tx.student.findUnique({ where: { id: realStudent.id } })), "real school's data untouched");
      assert.equal(await sys((tx) => tx.auditLog.count({ where: { action: "demo.remove", actorUserId: sa.id } })), 1);
      // The demo logins no longer work.
      const a = new Client();
      assert.doesNotMatch((await a.login(logins!.admin.email, logins!.admin.password)).location ?? "", /\/school/);
    });
  } finally {
    await s.action("/super-admin/demo", "removeDemo", []);
  }
});
