import "server-only";
import { randomBytes, randomInt } from "node:crypto";
import type { Tx } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { newQrToken } from "@/lib/students";
import { classDisplayName } from "@/lib/classes";
import { addDays, dateOnlyToDb, startOfDayInZone, todayInZone, weekday } from "@/lib/dates";

/*
 * Demo data: a complete, realistic school flagged is_demo, for showing the
 * product to customers. Everything it owns is removed again by
 * removeDemoData() (only demo schools and the internal demo plan).
 * Runs in the platform scope (Super Admin).
 */

const BOYS = ["Ahmed", "Ali", "Hamza", "Usman", "Bilal", "Hassan", "Zain", "Saad", "Faizan", "Umar", "Talha", "Rayan", "Ibrahim", "Hadi", "Arham", "Daniyal", "Shayan", "Abdullah", "Musa", "Yahya"];
const GIRLS = ["Ayesha", "Fatima", "Zainab", "Hira", "Maryam", "Aleena", "Sana", "Iqra", "Mahnoor", "Hafsa", "Eman", "Anaya", "Laiba", "Areeba", "Noor", "Khadija", "Alishba", "Minahil", "Inaya", "Rida"];
const FAMILY = ["Khan", "Ahmed", "Hussain", "Malik", "Qureshi", "Siddiqui", "Sheikh", "Butt", "Chaudhry", "Raza", "Iqbal", "Mirza", "Abbasi", "Rana", "Javed", "Aslam", "Farooq", "Shah", "Tariq", "Akhtar"];
const SUBJECTS = ["Mathematics", "English", "Urdu", "Science", "Islamiyat", "Social Studies", "Computer", "Physics"];
const pick = <T>(a: T[]) => a[randomInt(a.length)];

export const DEMO_STUDENT_CHOICES = [60, 120, 300, 500] as const;
const DEMO_DAYS = 20;
const GRADES = 8;
const SECTIONS = ["A", "B"];

export type DemoLogins = { schoolId: number; name: string; slug: string; admin: { email: string; password: string }; counter: { email: string; password: string } };

const demoPassword = () => `Demo-${randomBytes(9).toString("base64url")}`;

/** Creates one demo school with classes, students, teachers, a schedule and ~4 weeks of attendance. */
export async function createDemoSchool(tx: Tx, opts: { students: number; timezone: string }): Promise<DemoLogins> {
  const n = Math.min(500, Math.max(10, Math.round(opts.students)));
  const tz = opts.timezone;
  const count = await tx.school.count({ where: { isDemo: true } });
  const name = count ? `Demo School ${count + 1}` : "Demo School";
  const slug = `demo-${randomBytes(3).toString("hex")}`;

  // The internal demo plan (hidden from the price list: inactive).
  const plan =
    (await tx.plan.findFirst({ where: { isDemo: true } })) ??
    (await tx.plan.create({
      data: {
        name: `Demo plan (internal) ${randomBytes(2).toString("hex")}`,
        description: "Used only by demo schools. Removed with the demo data.",
        storageLimitBytes: BigInt(1024 * 1024 * 1024),
        studentLimit: 1000,
        priceMinor: 0,
        currency: "PKR",
        billingPeriod: "YEARLY",
        isActive: false,
        isDemo: true,
      },
    }));

  const enrolled = new Date(Date.now() - 90 * 86400_000);
  const school = await tx.school.create({
    data: { name, slug, timezone: tz, status: "ACTIVE", isDemo: true, contactEmail: `office@${slug}.example`, contactPhone: "042 000 0000", address: "1 Demo Road, Lahore", createdAt: enrolled },
  });
  await tx.subscription.create({
    data: {
      schoolId: school.id,
      planId: plan.id,
      status: "ACTIVE",
      storageLimitBytes: plan.storageLimitBytes,
      studentLimit: plan.studentLimit,
      priceMinor: 0,
      currency: plan.currency,
      startsAt: enrolled,
      endsAt: new Date(Date.now() + 365 * 86400_000),
      notes: "Demo subscription",
    },
  });
  // 07:30 - 08:30, 30 minutes grace, Monday to Friday.
  await tx.schoolSettings.create({
    data: { schoolId: school.id, principalName: "Mrs. Demo Principal", phone: "042 000 0000", email: `office@${slug}.example`, attendanceStartMinute: 450, attendanceEndMinute: 510, graceMinutes: 30, workingDays: 0b0111110 },
  });

  const admin = { email: `admin@${slug}.example`, password: demoPassword() };
  const counter = { email: `counter@${slug}.example`, password: demoPassword() };
  await tx.user.createMany({
    data: [
      { role: "SCHOOL_ADMIN", schoolId: school.id, email: admin.email, fullName: "Demo Admin", passwordHash: await hashPassword(admin.password) },
      { role: "COUNTER", schoolId: school.id, email: counter.email, fullName: "Main gate counter", passwordHash: await hashPassword(counter.password) },
    ],
  });

  // Classes: Grade 1-8, sections A and B.
  const classes: { id: number }[] = [];
  for (let g = 1; g <= GRADES; g++) {
    for (const sec of SECTIONS) {
      classes.push(
        await tx.classGroup.create({
          data: { schoolId: school.id, grade: `Grade ${g}`, section: sec, name: classDisplayName(`Grade ${g}`, sec), sortOrder: g, createdAt: enrolled },
          select: { id: true },
        }),
      );
    }
  }
  await tx.teacher.createMany({
    data: classes.slice(0, 8).map((c, i) => ({
      schoolId: school.id,
      fullName: `${i % 2 ? "Mr." : "Ms."} ${i % 2 ? pick(BOYS) : pick(GIRLS)} ${pick(FAMILY)}`,
      employeeCode: `T-${101 + i}`,
      phone: `0300 000 0${String(100 + i).padStart(3, "0")}`,
      subjects: SUBJECTS[i],
      qualification: i % 3 ? "M.A." : "M.Sc.",
      classGroupId: c.id,
    })),
  });

  // Students spread over the sections, roll numbers per section.
  const roll = new Map<number, number>();
  const rows = Array.from({ length: n }, (_, i) => {
    const cls = classes[i % classes.length];
    const r = (roll.get(cls.id) ?? 0) + 1;
    roll.set(cls.id, r);
    const girl = i % 2 === 1;
    const family = pick(FAMILY);
    return {
      schoolId: school.id,
      studentCode: `GR-${1001 + i}`,
      fullName: `${girl ? pick(GIRLS) : pick(BOYS)} ${family}`,
      classGroupId: cls.id,
      rollNo: String(r),
      guardianName: `${pick(BOYS)} ${family}`,
      guardianPhone: `0300 000 ${String(1000 + i).slice(-4)}`,
      gender: girl ? ("FEMALE" as const) : ("MALE" as const),
      dateOfBirth: new Date(Date.UTC(2012 + (i % GRADES) - 0, randomInt(12), 1 + randomInt(28))),
      qrToken: newQrToken(),
      createdAt: enrolled,
    };
  });
  await tx.student.createMany({ data: rows });
  const students = await tx.student.findMany({ where: { schoolId: school.id }, select: { id: true } });

  // About four weeks of school days before today: ~93% present (arrivals 07:30-08:55), the rest absent.
  const today = todayInZone(tz);
  const days: string[] = [];
  for (let d = addDays(today, -1); days.length < DEMO_DAYS; d = addDays(d, -1)) if (weekday(d) >= 1 && weekday(d) <= 5) days.push(d);
  const attendance = [];
  const closed = [];
  for (const d of days) {
    const start = startOfDayInZone(d, tz).getTime() + 450 * 60_000;
    let absent = 0;
    for (const s of students) {
      if (randomInt(100) < 93) {
        attendance.push({ studentId: s.id, schoolId: school.id, date: dateOnlyToDb(d), status: "PRESENT" as const, source: "QR_SCAN" as const, markedAt: new Date(start + randomInt(85 * 60) * 1000) });
      } else {
        absent++;
        attendance.push({ studentId: s.id, schoolId: school.id, date: dateOnlyToDb(d), status: "ABSENT" as const, source: "AUTO" as const, markedAt: new Date(start + 91 * 60_000) });
      }
    }
    closed.push({ schoolId: school.id, date: dateOnlyToDb(d), status: "FINALIZED", finalizedAt: new Date(start + 91 * 60_000), absentCount: absent });
  }
  await tx.attendance.createMany({ data: attendance });
  await tx.attendanceDay.createMany({ data: closed });
  return { schoolId: school.id, name, slug, admin, counter };
}

/** Removes EVERY demo school with all its data, and the demo plan. Real schools are never touched. */
export async function removeDemoData(tx: Tx): Promise<{ schools: number }> {
  const ids = (await tx.school.findMany({ where: { isDemo: true }, select: { id: true } })).map((s) => s.id);
  if (ids.length) {
    const bySchool = { schoolId: { in: ids } };
    const requests = (await tx.subscriptionRequest.findMany({ where: bySchool, select: { id: true } })).map((r) => r.id);
    await tx.attendanceDay.deleteMany({ where: bySchool });
    await tx.scanEvent.deleteMany({ where: bySchool });
    await tx.counterDevice.deleteMany({ where: bySchool });
    await tx.notificationRead.deleteMany({ where: bySchool });
    await tx.attendance.deleteMany({ where: bySchool });
    await tx.studentPhoto.deleteMany({ where: bySchool });
    await tx.teacher.deleteMany({ where: bySchool });
    await tx.student.deleteMany({ where: bySchool });
    await tx.schoolSettings.deleteMany({ where: bySchool });
    await tx.classGroup.deleteMany({ where: bySchool });
    await tx.paymentSubmission.deleteMany({ where: { OR: [bySchool, { requestId: { in: requests } }] } });
    await tx.emailOutbox.deleteMany({ where: { requestId: { in: requests } } });
    await tx.subscriptionRequest.deleteMany({ where: { id: { in: requests } } });
    await tx.payment.deleteMany({ where: bySchool });
    await tx.subscription.deleteMany({ where: bySchool });
    await tx.notification.deleteMany({ where: bySchool });
    await tx.auditLog.deleteMany({ where: bySchool });
    await tx.user.deleteMany({ where: bySchool });
    await tx.school.deleteMany({ where: { id: { in: ids }, isDemo: true } });
  }
  await tx.plan.deleteMany({ where: { isDemo: true, subscriptions: { none: {} }, requests: { none: {} }, approvedRequests: { none: {} } } });
  return { schools: ids.length };
}
