import { test } from "node:test";
import assert from "node:assert/strict";
import { Client, Form, makeSchool, sys, uid } from "./lib";
import type { ImportReport } from "../../src/lib/import-types";
import { qrPayload } from "../../src/lib/students";
import { fmtMinute, minuteInZone } from "../../src/lib/attendance-window";

const csv = (rows: string[][]) => new Blob([rows.map((r) => r.join(",")).join("\r\n")], { type: "text/csv" });
const file = (blob: Blob, name: string) => new File([blob], name, { type: blob.type });
const TZ = "Asia/Karachi";

test("School Admin: sections, student details, teachers, schedule, reports (Phase 18)", async (t) => {
  const school = await makeSchool({});
  const other = await makeSchool({});
  const a = new Client();
  await a.login(school.admin.email, school.admin.password);
  const b = new Client();
  await b.login(other.admin.email, other.admin.password);
  let sectionA = 0;
  let sectionB = 0;

  await t.test("a class can have sections", async () => {
    for (const section of ["A", "B"]) {
      const r = await a.action("/school/classes", "saveClass", [undefined, new Form({ grade: "Grade 7", section, sortOrder: "7" })]);
      assert.match(JSON.stringify(r.result), /added/);
    }
    const rows = await sys((tx) => tx.classGroup.findMany({ where: { schoolId: school.id }, orderBy: { section: "asc" } }));
    assert.deepEqual(rows.map((r) => r.name), ["Grade 7 - A", "Grade 7 - B"]);
    [sectionA, sectionB] = rows.map((r) => r.id);
    const page = await a.get("/school/classes");
    assert.match(page.text, /Grade 7/);
    assert.match(page.text, /Section A/);
    assert.match(page.text, /Section B/);
    const bad = await a.action("/school/classes", "saveClass", [undefined, new Form({ grade: "Grade 7", section: "A - B", sortOrder: "" })]);
    assert.match(JSON.stringify(bad.result), /can't contain/);
  });

  await t.test("students get GR No., roll number and guardian details; roll numbers are unique per section", async () => {
    const base = { fullName: "Hamza Ali", classGroupId: String(sectionA), rollNo: "12", guardianName: "Ali Raza", guardianPhone: "0300 1234567", gender: "MALE", dateOfBirth: "2014-05-03" };
    const ok = await a.action("/school/students/new", "createStudent", [undefined, new Form({ ...base, studentCode: `GR-${uid()}` })]);
    assert.match(ok.redirect ?? "", /\/school\/students\/\d+/);
    const s = await sys((tx) => tx.student.findFirstOrThrow({ where: { schoolId: school.id, fullName: "Hamza Ali" } }));
    assert.equal(s.rollNo, "12");
    assert.equal(s.guardianPhone, "0300 1234567");
    assert.equal(s.gender, "MALE");
    assert.equal(s.dateOfBirth?.toISOString().slice(0, 10), "2014-05-03");

    const clash = await a.action("/school/students/new", "createStudent", [undefined, new Form({ ...base, fullName: "Other Kid", studentCode: `GR-${uid()}` })]);
    assert.match(JSON.stringify(clash.result), /Roll number 12 is already used by Hamza Ali/);
    const otherSection = await a.action("/school/students/new", "createStudent", [undefined, new Form({ ...base, fullName: "Section B Kid", classGroupId: String(sectionB), studentCode: `GR-${uid()}` })]);
    assert.match(otherSection.redirect ?? "", /\/school\/students\/\d+/, "same roll number is fine in another section");
    const badPhone = await a.action("/school/students/new", "createStudent", [undefined, new Form({ ...base, rollNo: "", guardianPhone: "abc", studentCode: `GR-${uid()}` })]);
    assert.match(JSON.stringify(badPhone.result), /valid phone/);

    const list = await a.get("/school/students?q=12");
    assert.match(list.text, /GR No\./);
    assert.match(list.text, /Hamza Ali/, "search finds a roll number");
    const detail = await a.get(`/school/students/${s.id}`);
    assert.match(detail.text, /Present %/);
  });

  await t.test("import reads Class + Section, Roll No and guardian columns", async () => {
    const rows = [
      ["GR No", "Full Name", "Class", "Section", "Roll No", "Guardian Name", "Guardian Phone"],
      [`IM-${uid()}`, "Import Sana", "Grade 7", "A", "13", "Imran", "0301 7654321"],
      [`IM-${uid()}`, "Import Zaid", "Grade 8", "C", "1", "", ""],
      [`IM-${uid()}`, "Roll Clash", "Grade 7", "A", "12", "", ""],
    ];
    const run = (intent: "preview" | "commit") =>
      a.action<{ ok?: boolean; error?: string; data?: ImportReport }>("/school/import", "importStudents", [
        undefined,
        new Form({ file: file(csv(rows), "sections.csv"), intent, mode: "skip", createClasses: "on", lastModified: "1" }),
      ]);
    const preview = (await run("preview")).result.data!;
    assert.equal(preview.create, 2);
    assert.equal(preview.errors, 1);
    assert.ok(preview.rows.some((r) => r.messages.some((m) => /Roll No 12 is already used by Hamza Ali/.test(m))));
    assert.deepEqual(preview.newClasses, ["Grade 8 - C"]);
    await run("commit");
    const sana = await sys((tx) => tx.student.findFirstOrThrow({ where: { schoolId: school.id, fullName: "Import Sana" }, include: { classGroup: true } }));
    assert.equal(sana.classGroup?.name, "Grade 7 - A");
    assert.equal(sana.rollNo, "13");
    assert.equal(sana.guardianPhone, "0301 7654321");
    const g8 = await sys((tx) => tx.classGroup.findFirstOrThrow({ where: { schoolId: school.id, name: "Grade 8 - C" } }));
    assert.deepEqual([g8.grade, g8.section], ["Grade 8", "C"]);
  });

  await t.test("teachers: add, edit, class teacher, leave; other schools can't see them", async () => {
    const bad = await a.action("/school/teachers/new", "saveTeacher", [undefined, new Form({ fullName: "", employeeCode: "", phone: "", email: "x", subjects: "", qualification: "", classGroupId: "", joinedOn: "", notes: "" })]);
    assert.match(JSON.stringify(bad.result), /Enter the teacher's full name/);
    assert.match(JSON.stringify(bad.result), /valid email/);
    const fields = { fullName: "Maryam Siddiqui", employeeCode: "T-07", phone: "0300 5550000", email: "MARYAM@school.example", subjects: "Mathematics", qualification: "M.Sc.", classGroupId: String(sectionA), joinedOn: "2020-08-01", notes: "" };
    const ok = await a.action("/school/teachers/new", "saveTeacher", [undefined, new Form(fields)]);
    assert.match(ok.redirect ?? "", /\/school\/teachers\/\d+\?created=1/);
    const tch = await sys((tx) => tx.teacher.findFirstOrThrow({ where: { schoolId: school.id } }));
    assert.equal(tch.email, "maryam@school.example");
    assert.equal(tch.classGroupId, sectionA);
    const dup = await a.action("/school/teachers/new", "saveTeacher", [undefined, new Form({ ...fields, fullName: "Copy", employeeCode: "t-07" })]);
    assert.match(JSON.stringify(dup.result), /already used by Maryam Siddiqui/);
    assert.match((await a.get("/school/teachers")).text, /Maryam Siddiqui/);
    assert.match((await a.get("/school/classes")).text, /Maryam Siddiqui/, "class teacher shown on the class");

    // Another school: the teacher does not exist for them.
    assert.doesNotMatch((await b.get("/school/teachers")).text, /Maryam Siddiqui/);
    const steal = await b.action(`/school/teachers/${tch.id}`, "saveTeacher", [undefined, new Form({ ...fields, teacherId: String(tch.id), fullName: "Hacked" })]);
    assert.match(JSON.stringify(steal.result), /not found|Choose a class/);
    assert.equal((await sys((tx) => tx.teacher.findUniqueOrThrow({ where: { id: tch.id } }))).fullName, "Maryam Siddiqui");

    const left = await a.action(`/school/teachers/${tch.id}`, "setTeacherActive", [undefined, new Form({ teacherId: String(tch.id), active: "false" })]);
    assert.equal((left.result as { ok?: boolean }).ok, true);
    const after = await sys((tx) => tx.teacher.findUniqueOrThrow({ where: { id: tch.id } }));
    assert.equal(after.isActive, false);
    assert.equal(after.classGroupId, null, "leaving clears the class-teacher role");
  });

  await t.test("the attendance schedule controls when scans count", async () => {
    // (The test client sends one value per field; one school day is enough to check validation.)
    const save = (start: string, end: string, grace: string) => a.action("/school/settings", "saveSchedule", [undefined, new Form({ start, end, grace, days: "1" })]);
    const bad = await save("09:00", "08:00", "30");
    assert.match(JSON.stringify(bad.result), /end time must be after/);
    const half = await save("08:00", "", "30");
    assert.match(JSON.stringify(half.result), /Enter a time like 09:00/);

    const s = await sys((tx) => tx.student.findFirstOrThrow({ where: { schoolId: school.id, fullName: "Hamza Ali" } }));
    const scan = async () => (await a.action<{ kind: string; message?: string }>("/school/scan", "scanQr", [qrPayload(s.qrToken)])).result;
    const setWindow = (start: number, end: number, grace: number, days = 127) =>
      sys((tx) =>
        tx.schoolSettings.upsert({
          where: { schoolId: school.id },
          update: { attendanceStartMinute: start, attendanceEndMinute: end, graceMinutes: grace, workingDays: days },
          create: { schoolId: school.id, attendanceStartMinute: start, attendanceEndMinute: end, graceMinutes: grace, workingDays: days },
        }),
      );
    const m = minuteInZone(TZ);
    if (m <= 1300) {
      await setWindow(m + 60, m + 120, 0);
      const early = await scan();
      assert.equal(early.kind, "early");
      assert.match(early.message ?? "", new RegExp(`opens at ${fmtMinute(m + 60)}`));
    }
    if (m >= 45) {
      await setWindow(0, m - 40, 10);
      assert.equal((await scan()).kind, "closed");
    }
    await setWindow(Math.max(0, m - 60), Math.min(1439, m + 60), 30, 127 & ~(1 << new Date(new Date().toLocaleString("en-US", { timeZone: TZ })).getDay()));
    assert.equal((await scan()).kind, "dayoff");
    await setWindow(Math.max(0, m - 60), Math.min(1439, m + 60), 30);
    assert.equal((await scan()).kind, "ok", "inside the window the scan counts");

    // Saving through the form works and is shown on the settings page.
    const ok = await a.action("/school/settings", "saveSchedule", [undefined, new Form({ start: "07:45", end: "08:30", grace: "20", days: "1" })]);
    assert.match(JSON.stringify(ok.result), /07:45 – 08:30 \(\+20 min grace\)/);
    assert.match((await a.get("/school/settings")).html, /value="07:45"/);
    // School B never sees School A's schedule.
    assert.doesNotMatch((await b.get("/school/settings")).html, /value="07:45"/);
  });

  await t.test("school profile is saved for the own school only", async () => {
    const r = await a.action("/school/settings", "saveProfile", [undefined, new Form({ principalName: "Dr. Saima Noor", phone: "042 111 222", email: "Office@School.example", address: "1 Mall Road", website: "" })]);
    assert.match(JSON.stringify(r.result), /saved/);
    const row = await sys((tx) => tx.schoolSettings.findUniqueOrThrow({ where: { schoolId: school.id } }));
    assert.equal(row.principalName, "Dr. Saima Noor");
    assert.equal(row.email, "office@school.example");
  });

  await t.test("reports: daily by class with who is missing, monthly by class", async () => {
    const daily = await a.get("/school/reports");
    assert.equal(daily.status, 200);
    assert.match(daily.text, /Grade 7 - A/);
    assert.match(daily.text, /Not present/);
    assert.match(daily.text, /Import Sana/, "a student without attendance today is listed");
    assert.match(daily.text, /0301 7654321/, "guardian phone for follow-up");
    const monthly = await a.get("/school/reports?view=monthly");
    assert.match(monthly.text, /Attendance rate/);
    assert.match(monthly.text, /Grade 8 - C/);
  });
});
