import { test } from "node:test";
import assert from "node:assert/strict";
import { Client, Form, makeSchool, sys, uid, withCnic } from "./lib";
import type { ImportReport } from "../../src/lib/import-types";
import { qrPayload } from "../../src/lib/students";
import { fmtMinute, minuteInZone } from "../../src/lib/attendance-window";

const csv = (rows: string[][]) => new Blob([withCnic(rows).map((r) => r.join(",")).join("\r\n")], { type: "text/csv" });
const file = (blob: Blob, name: string) => new File([blob], name, { type: blob.type });
const TZ = "Asia/Karachi";

test("School Admin: sections, student details, schedule, reports (Phase 18)", async (t) => {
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

  await t.test("the attendance schedule controls when scans count", async () => {
    // The form sends 12-hour parts: hour, minute, AM/PM. (The test client sends one value per field; one school day is enough.)
    const save = (start: [string, string, string], end: [string, string, string], grace: string) =>
      a.action("/school/settings", "saveSchedule", [
        undefined,
        new Form({ mode: "window", startHour: start[0], startMinute: start[1], startPeriod: start[2], endHour: end[0], endMinute: end[1], endPeriod: end[2], grace, days: "1" }),
      ]);
    const bad = await save(["9", "00", "AM"], ["8", "00", "AM"], "30");
    assert.match(JSON.stringify(bad.result), /end time must be after the start time \(check AM \/ PM\)/);
    const pmMistake = await save(["8", "00", "PM"], ["9", "00", "AM"], "30");
    assert.match(JSON.stringify(pmMistake.result), /end time must be after/);
    const half = await save(["8", "00", "AM"], ["", "", ""], "30");
    assert.match(JSON.stringify(half.result), /Choose the end time/);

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
      assert.match(early.message ?? "", /(AM|PM)\.$/, "12-hour time");
    }
    if (m >= 45) {
      await setWindow(0, m - 40, 10);
      const closed = await scan();
      assert.equal(closed.kind, "closed");
      assert.equal(closed.message, "Attendance window closed. Please contact the admin to update your attendance manually.");
    }
    await setWindow(Math.max(0, m - 60), Math.min(1439, m + 60), 30, 127 & ~(1 << new Date(new Date().toLocaleString("en-US", { timeZone: TZ })).getDay()));
    assert.equal((await scan()).kind, "dayoff");
    await setWindow(Math.max(0, m - 60), Math.min(1439, m + 60), 30);
    assert.equal((await scan()).kind, "ok", "inside the window the scan counts");

    // Saving through the form works and is shown on the settings page.
    const ok = await save(["7", "45", "AM"], ["8", "30", "AM"], "20");
    assert.match(JSON.stringify(ok.result), /7:45 AM – 8:30 AM \(\+20 min grace\)/);
    const page = (await a.get("/school/settings")).text;
    assert.match(page, /7:45 AM – 8:30 AM/, "timeline shows the saved window");
    assert.match(page, /After 8:50 AM/, "end + grace");
    assert.match(page, /Until 10:50 AM/, "2-hour offline buffer");
    // School B never sees School A's schedule.
    assert.doesNotMatch((await b.get("/school/settings")).text, /7:45 AM – 8:30 AM/);
    // "All day" removes the window.
    const allDay = await a.action("/school/settings", "saveSchedule", [undefined, new Form({ mode: "allday", grace: "20", days: "1" })]);
    assert.match(JSON.stringify(allDay.result), /No time window/);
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
