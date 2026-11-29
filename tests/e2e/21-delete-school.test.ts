import { test } from "node:test";
import assert from "node:assert/strict";
import { Client, Form, makeSchool, makeSuperAdmin, redirectsTo, sys, uid } from "./lib";
import { newQrToken } from "../../src/lib/students";

test("Super Admin permanently deletes a school", async (t) => {
  const sa = await makeSuperAdmin();
  const s = new Client();
  await s.login(sa.email, sa.password);
  const doomed = await makeSchool({});
  const other = await makeSchool({});
  const page = `/super-admin/schools/${doomed.id}`;
  await sys(async (tx) => {
    const cls = await tx.classGroup.create({ data: { schoolId: doomed.id, name: "Grade 2", grade: "Grade 2" } });
    const st = await tx.student.create({ data: { schoolId: doomed.id, studentCode: `DEL-${uid()}`, fullName: "Gone Kid", classGroupId: cls.id, qrToken: newQrToken() } });
    await tx.attendance.create({ data: { schoolId: doomed.id, studentId: st.id, date: new Date("2026-11-20"), status: "PRESENT", source: "QR_SCAN" } });
    await tx.auditLog.create({ data: { schoolId: doomed.id, action: "test.history", actorUserId: sa.id } });
  });
  const otherStudent = await sys((tx) => tx.student.create({ data: { schoolId: other.id, studentCode: `KEEP-${uid()}`, fullName: "Kept Kid", qrToken: newQrToken() } }));
  const del = (c: Client, confirmName: string) => c.action(page, "deleteSchool", [undefined, new Form({ schoolId: String(doomed.id), confirmName })]);

  await t.test("the school page has a danger zone", async () => {
    const r = await s.get(page);
    assert.match(r.text, /Danger zone/);
    assert.match(r.text, /Permanently delete school/);
  });

  await t.test("a wrong name deletes nothing; School Admins can't delete", async () => {
    const wrong = await del(s, `${doomed.name} x`);
    assert.match(JSON.stringify(wrong.result), /does not match/);
    const a = new Client();
    await a.login(doomed.admin.email, doomed.admin.password);
    const r = await del(a, doomed.name);
    assert.ok(r.redirect?.includes("/school"));
    assert.ok(await sys((tx) => tx.school.findUnique({ where: { id: doomed.id } })));
  });

  await t.test("the exact name deletes the school and all its data in one go", async () => {
    const r = await del(s, doomed.name);
    assert.match(r.redirect ?? "", /\/super-admin\/schools\?deleted=/);
    const left = await sys(async (tx) => ({
      school: await tx.school.count({ where: { id: doomed.id } }),
      students: await tx.student.count({ where: { schoolId: doomed.id } }),
      attendance: await tx.attendance.count({ where: { schoolId: doomed.id } }),
      classes: await tx.classGroup.count({ where: { schoolId: doomed.id } }),
      users: await tx.user.count({ where: { schoolId: doomed.id } }),
      subscriptions: await tx.subscription.count({ where: { schoolId: doomed.id } }),
    }));
    assert.deepEqual(left, { school: 0, students: 0, attendance: 0, classes: 0, users: 0, subscriptions: 0 });
    // History stays (detached), and the deletion is recorded.
    const history = await sys((tx) => tx.auditLog.findFirstOrThrow({ where: { action: "test.history", actorUserId: sa.id } }));
    assert.equal(history.schoolId, null);
    const entry = await sys((tx) => tx.auditLog.findFirstOrThrow({ where: { action: "school.delete", entityId: String(doomed.id) } }));
    assert.equal(entry.actorUserId, sa.id);
    assert.match(JSON.stringify(entry.details), new RegExp(doomed.name));
    // Other schools are untouched; the deleted admin can't sign in.
    assert.ok(await sys((tx) => tx.student.findUnique({ where: { id: otherStudent.id } })));
    const gone = await new Client().login(doomed.admin.email, doomed.admin.password);
    assert.ok(!redirectsTo(gone, "/school"));
    assert.match((await s.get(`/super-admin/schools?deleted=${encodeURIComponent(doomed.name)}`)).text, /permanently deleted/);
  });
});
