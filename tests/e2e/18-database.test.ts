import { test } from "node:test";
import assert from "node:assert/strict";
import { Client, Form, makeSchool, makeSuperAdmin, redirectsTo, sys, uid } from "./lib";
import { newQrToken } from "../../src/lib/students";

test("Database monitoring (Phase 22)", async (t) => {
  const sa = await makeSuperAdmin();
  const s = new Client();
  await s.login(sa.email, sa.password);
  const school = await makeSchool({});
  await sys((tx) =>
    tx.student.createMany({ data: Array.from({ length: 5 }, () => ({ schoolId: school.id, studentCode: `D-${uid()}`, fullName: "Db Kid", qrToken: newQrToken() })) }),
  );
  const before = await sys((tx) => tx.platformSettings.findUnique({ where: { id: 1 }, select: { dbLimitBytes: true } }));

  try {
    await t.test("the Super Admin sees real table sizes and per-school estimates", async () => {
      const page = await s.get("/super-admin/database");
      assert.equal(page.status, 200);
      assert.match(page.text, /Database size/);
      assert.match(page.text, /attendance/);
      assert.match(page.text, /student_photos/);
      assert.match(page.text, /Estimate/);
      assert.match(page.text, new RegExp(school.name));
      // Opening the page keeps a daily measurement.
      const last = await sys((tx) => tx.dbSizeSnapshot.findFirst({ orderBy: { takenAt: "desc" } }));
      assert.ok(last && Date.now() - last.takenAt.getTime() < 21 * 3600_000);
      assert.ok(Number(last.databaseBytes) > 1024 * 1024, "a real database size");
      assert.ok(Array.isArray(last.tables) && (last.tables as { name: string }[]).some((x) => x.name === "students"));
    });

    await t.test("measure now adds to the growth history", async () => {
      const n = await sys((tx) => tx.dbSizeSnapshot.count());
      const r = await s.action("/super-admin/database", "takeSnapshotNow", []);
      assert.match(JSON.stringify(r.result), /Measured/);
      assert.equal(await sys((tx) => tx.dbSizeSnapshot.count()), n + 1);
    });

    await t.test("the plan limit is validated and shows the room left", async () => {
      const bad = await s.action("/super-admin/database", "saveDbLimit", [undefined, new Form({ limitMb: "lots" })]);
      assert.match(JSON.stringify(bad.result), /Enter the limit in MB/);
      const ok = await s.action("/super-admin/database", "saveDbLimit", [undefined, new Form({ limitMb: "102400" })]);
      assert.match(JSON.stringify(ok.result), /saved/);
      assert.equal(Number((await sys((tx) => tx.platformSettings.findUniqueOrThrow({ where: { id: 1 } }))).dbLimitBytes), 102400 * 1024 * 1024);
      assert.match((await s.get("/super-admin/database")).text, /left of 100 GB/);
    });

    await t.test("schools cannot see database monitoring", async () => {
      const a = new Client();
      await a.login(school.admin.email, school.admin.password);
      assert.ok(redirectsTo(await a.get("/super-admin/database"), "/school"));
      const r = await a.action("/super-admin/database", "saveDbLimit", [undefined, new Form({ limitMb: "1" })]);
      assert.ok(r.redirect?.includes("/school"), "action refused");
      assert.equal(Number((await sys((tx) => tx.platformSettings.findUniqueOrThrow({ where: { id: 1 } }))).dbLimitBytes), 102400 * 1024 * 1024);
      assert.equal((await new Client().get("/api/cron/daily")).status, 401);
    });
  } finally {
    await sys((tx) => tx.platformSettings.updateMany({ where: { id: 1 }, data: { dbLimitBytes: before?.dbLimitBytes ?? null } }));
  }
});
