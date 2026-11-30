import { test } from "node:test";
import assert from "node:assert/strict";
import { Client, Form, makeSchool, makeSuperAdmin, sys, uid, withCnic } from "./lib";
import type { ImportReport } from "../../src/lib/import-types";
import { qrPayload } from "../../src/lib/students";

const csv = (rows: string[][]) => new Blob([withCnic(rows).map((r) => r.join(",")).join("\r\n")], { type: "text/csv" });
const file = (blob: Blob, name: string) => new File([blob], name, { type: blob.type });

test("student limit per plan (Phase 17)", async (t) => {
  const school = await makeSchool({});
  // Put the school's current subscription on a 3-student limit.
  await sys((tx) => tx.subscription.updateMany({ where: { schoolId: school.id, status: "ACTIVE" }, data: { studentLimit: 3 } }));
  const a = new Client();
  await a.login(school.admin.email, school.admin.password);
  const add = (code: string) => a.action("/school/students/new", "createStudent", [undefined, new Form({ studentCode: code, fullName: `Limit Kid ${code}`, classGroupId: "" })]);
  const prefix = `L${uid()}`;

  await t.test("students can be added up to the limit, then adding is refused with a clear message", async () => {
    for (let i = 1; i <= 3; i++) assert.match((await add(`${prefix}-${i}`)).redirect ?? "", /\/school\/students\/\d+/);
    const fourth = await add(`${prefix}-4`);
    assert.match(JSON.stringify(fourth.result), /allows up to 3 active students and you already have 3/);
    assert.match(JSON.stringify(fourth.result), /Plan limit reached\. Please upgrade to add more students\./);
    assert.equal(await sys((tx) => tx.student.count({ where: { schoolId: school.id } })), 3);
    const dash = await a.get("/school");
    assert.match(dash.text, /Plan limit reached/);
    assert.match(dash.text, /of 3 allowed/);
    assert.match((await a.get("/school/students")).text, /Plan limit reached/);
    assert.match((await a.get("/school/plan")).text, /3 of 3 active/);
  });

  await t.test("attendance still works when the limit is reached", async () => {
    const s = await sys((tx) => tx.student.findFirstOrThrow({ where: { schoolId: school.id } }));
    const r = await a.action<{ kind: string }>("/school/scan", "scanQr", [qrPayload(s.qrToken)]);
    assert.equal(r.result.kind, "ok");
  });

  await t.test("only ACTIVE students count: deactivating frees a place, reactivating needs one", async () => {
    const s = await sys((tx) => tx.student.findFirstOrThrow({ where: { schoolId: school.id, studentCode: `${prefix}-1` } }));
    const off = await a.action(`/school/students/${s.id}`, "setStudentStatus", [undefined, new Form({ studentId: String(s.id), status: "INACTIVE" })]);
    assert.equal((off.result as { ok?: boolean }).ok, true);
    assert.match((await add(`${prefix}-5`)).redirect ?? "", /\/school\/students\/\d+/, "a freed place can be used");
    const back = await a.action(`/school/students/${s.id}`, "setStudentStatus", [undefined, new Form({ studentId: String(s.id), status: "ACTIVE" })]);
    assert.match(JSON.stringify(back.result), /allows up to 3 active students/);
    assert.equal((await sys((tx) => tx.student.findUniqueOrThrow({ where: { id: s.id } }))).status, "INACTIVE");
  });

  await t.test("an import that would pass the limit is refused as a whole, already in the preview", async () => {
    await sys((tx) => tx.subscription.updateMany({ where: { schoolId: school.id, status: "ACTIVE" }, data: { studentLimit: 4 } }));
    const rows = [["Student ID", "Full Name", "Class"], [`${prefix}-I1`, "Import One", ""], [`${prefix}-I2`, "Import Two", ""]];
    const run = (intent: "preview" | "commit") =>
      a.action<{ ok?: boolean; error?: string; data?: ImportReport }>("/school/import", "importStudents", [
        undefined,
        new Form({ file: file(csv(rows), "limit.csv"), intent, mode: "skip", createClasses: "on", lastModified: "1" }),
      ]);
    const preview = (await run("preview")).result;
    assert.equal(preview.data?.students.enough, false);
    assert.match(preview.data?.students.message ?? "", /only 1 more can be added \(you tried 2\)/);
    assert.match(preview.data?.students.message ?? "", /^Plan limit reached\. Please upgrade to add more students\./);
    const commit = (await run("commit")).result;
    assert.match(commit.error ?? "", /only 1 more can be added/);
    assert.equal(await sys((tx) => tx.student.count({ where: { schoolId: school.id, studentCode: { startsWith: `${prefix}-I` } } })), 0, "nothing imported");
  });

  await t.test("students added at the same moment cannot pass the limit together", async () => {
    // 3 active now, limit 4: of three simultaneous additions exactly one wins.
    const results = await Promise.all([1, 2, 3].map((i) => add(`${prefix}-P${i}`)));
    const ok = results.filter((r) => /\/school\/students\/\d+/.test(r.redirect ?? "")).length;
    assert.equal(ok, 1);
    assert.equal(await sys((tx) => tx.student.count({ where: { schoolId: school.id, status: "ACTIVE" } })), 4);
  });

  await t.test("the Super Admin school list shows usage against the plan's limits", async () => {
    const sa = await makeSuperAdmin();
    const c = new Client();
    await c.login(sa.email, sa.password);
    const list = await c.get(`/super-admin/schools?q=${encodeURIComponent(school.slug)}`);
    assert.match(list.text, /Storage \(used \/ allowed\)/);
    assert.match(list.text, /4 \/ 4/);
    assert.match(list.text, /of 100 MB|\/ 100 MB/);
    assert.match((await c.get(`/super-admin/schools/${school.id}`)).text, /of 4 allowed/);
  });
});
