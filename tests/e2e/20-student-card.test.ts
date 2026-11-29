import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Client, Form, makeSchool, sys, testCnic, uid } from "./lib";
import { newQrToken } from "../../src/lib/students";

type CardState = {
  error?: string;
  cards?: { fullName: string; className: string | null; rollNo: string | null; schoolName: string; qr: string; guardianName: string | null; guardianPhone: string | null; cnic: string }[];
};

test("Public student card (/student-card)", async (t) => {
  const school = await makeSchool({});
  const cls = await sys((tx) => tx.classGroup.create({ data: { schoolId: school.id, name: "Grade 6 - A", grade: "Grade 6", section: "A" } }));
  const cnic = testCnic();
  const student = await sys((tx) =>
    tx.student.create({
      data: {
        schoolId: school.id,
        studentCode: `SC-${uid()}`,
        fullName: "Card Kid",
        cnic,
        dateOfBirth: new Date("2013-02-14"),
        classGroupId: cls.id,
        rollNo: "9",
        guardianName: "Card Father",
        guardianPhone: "0300 7654321",
        qrToken: newQrToken(),
      },
    }),
  );
  // A fresh "network" per test run so the per-IP limit never interferes.
  const visitor = () => {
    const c = new Client();
    c.headers["x-forwarded-for"] = `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${randomBytes(1)[0]}`;
    return c;
  };
  const lookup = (c: Client, fields: Record<string, string>) => c.action<CardState>("/student-card", "lookupCard", [undefined, new Form(fields)]);

  await t.test("the page stands alone: no menu, no sign-in, no links into the app", async () => {
    const page = await new Client().get("/student-card");
    assert.equal(page.status, 200);
    assert.match(page.text, /Make your student ID card/);
    for (const link of ["/login", "/school", "/super-admin", "/pricing", "/counter"]) {
      assert.ok(!page.html.includes(`href="${link}`), `no link to ${link}`);
    }
  });

  await t.test("CNIC + date of birth unlock only what is printed on the card", async () => {
    const c = visitor();
    const ok = await lookup(c, { cnic: cnic.replace(/-/g, ""), dob: "2013-02-14" });
    assert.deepEqual(ok.result?.cards, [
      { fullName: "Card Kid", className: "Grade 6 - A", rollNo: "9", schoolName: school.name, qr: `ATT1:${student.qrToken}`, guardianName: "Card Father", guardianPhone: "0300 7654321", cnic },
    ]);
    const wrong = await lookup(c, { cnic, dob: "2013-02-15" });
    assert.match(wrong.result?.error ?? "", /No student found/);
    const bad = await lookup(c, { cnic: "123", dob: "2013-02-14" });
    assert.match(bad.result?.error ?? "", /13 digits/);
  });

  await t.test("inactive students and inactive schools are not shown", async () => {
    await sys((tx) => tx.student.update({ where: { id: student.id }, data: { status: "INACTIVE" } }));
    assert.match((await lookup(visitor(), { cnic, dob: "2013-02-14" })).result?.error ?? "", /No student found/);
    await sys((tx) => tx.student.update({ where: { id: student.id }, data: { status: "ACTIVE" } }));
    await sys((tx) => tx.school.update({ where: { id: school.id }, data: { status: "INACTIVE" } }));
    assert.match((await lookup(visitor(), { cnic, dob: "2013-02-14" })).result?.error ?? "", /No student found/);
    await sys((tx) => tx.school.update({ where: { id: school.id }, data: { status: "ACTIVE" } }));
  });

  await t.test("guessing birth dates is stopped after 5 failed tries", async () => {
    const target = testCnic();
    await sys((tx) => tx.student.create({ data: { schoolId: school.id, studentCode: `SC-${uid()}`, fullName: "Guarded Kid", cnic: target, dateOfBirth: new Date("2012-01-01"), qrToken: newQrToken() } }));
    for (let i = 1; i <= 5; i++) await lookup(visitor(), { cnic: target, dob: `2011-01-0${i}` });
    const blocked = await lookup(visitor(), { cnic: target, dob: "2012-01-01" });
    assert.match(blocked.result?.error ?? "", /Too many tries/);
  });
});
