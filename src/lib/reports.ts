import "server-only";
import type { Tx } from "@/lib/db";
import { dateOnlyToDb, shiftMonth } from "@/lib/dates";

/* Attendance reports for one school (run inside that school's scope). */

export type ClassDay = { classGroupId: number | null; active: number; present: number; absent: number };

/** Per class section: active students and today's present / absent marks. */
export async function dailyByClass(tx: Tx, schoolId: number, date: string): Promise<ClassDay[]> {
  const rows = await tx.$queryRaw<{ class_group_id: number | null; active: bigint; present: bigint; absent: bigint }[]>`
    SELECT s.class_group_id,
           count(*) AS active,
           count(*) FILTER (WHERE a.status = 'PRESENT') AS present,
           count(*) FILTER (WHERE a.status = 'ABSENT') AS absent
      FROM students s
      LEFT JOIN attendance a ON a.student_id = s.id AND a.date = ${dateOnlyToDb(date)}::date
     WHERE s.school_id = ${schoolId} AND s.status = 'ACTIVE'
     GROUP BY s.class_group_id`;
  return rows.map((r) => ({ classGroupId: r.class_group_id, active: Number(r.active), present: Number(r.present), absent: Number(r.absent) }));
}

export type Missing = { id: number; fullName: string; studentCode: string; rollNo: string | null; className: string | null; guardianPhone: string | null; status: "ABSENT" | null };

/** Active students who are absent or not marked on `date` (optionally one class). */
export async function missingOn(tx: Tx, date: string, classGroupId: number | null, limit = 500): Promise<Missing[]> {
  const rows = await tx.student.findMany({
    where: {
      status: "ACTIVE",
      ...(classGroupId !== null && { classGroupId }),
      attendance: { none: { date: dateOnlyToDb(date), status: "PRESENT" } },
    },
    orderBy: [{ classGroup: { sortOrder: "asc" } }, { classGroup: { name: "asc" } }, { rollNo: "asc" }, { fullName: "asc" }],
    take: limit,
    select: {
      id: true,
      fullName: true,
      studentCode: true,
      rollNo: true,
      guardianPhone: true,
      classGroup: { select: { name: true } },
      attendance: { where: { date: dateOnlyToDb(date) }, select: { status: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    fullName: r.fullName,
    studentCode: r.studentCode,
    rollNo: r.rollNo,
    guardianPhone: r.guardianPhone,
    className: r.classGroup?.name ?? null,
    status: r.attendance[0]?.status === "ABSENT" ? "ABSENT" : null,
  }));
}

export type ClassMonth = { classGroupId: number | null; students: number; present: number; absent: number };

/** Per class section for one month: active students and their present / absent marks. */
export async function monthlyByClass(tx: Tx, schoolId: number, month: string): Promise<{ rows: ClassMonth[]; schoolDays: number }> {
  const from = dateOnlyToDb(`${month}-01`);
  const to = dateOnlyToDb(`${shiftMonth(month, 1)}-01`);
  const [rows, days] = await Promise.all([
    tx.$queryRaw<{ class_group_id: number | null; students: bigint; present: bigint; absent: bigint }[]>`
      SELECT s.class_group_id,
             count(DISTINCT s.id) AS students,
             count(a.student_id) FILTER (WHERE a.status = 'PRESENT') AS present,
             count(a.student_id) FILTER (WHERE a.status = 'ABSENT') AS absent
        FROM students s
        LEFT JOIN attendance a ON a.student_id = s.id AND a.date >= ${from}::date AND a.date < ${to}::date
       WHERE s.school_id = ${schoolId} AND s.status = 'ACTIVE'
       GROUP BY s.class_group_id`,
    tx.$queryRaw<{ n: bigint }[]>`
      SELECT count(DISTINCT date) AS n FROM attendance
       WHERE school_id = ${schoolId} AND date >= ${from}::date AND date < ${to}::date AND status = 'PRESENT'`,
  ]);
  return {
    rows: rows.map((r) => ({ classGroupId: r.class_group_id, students: Number(r.students), present: Number(r.present), absent: Number(r.absent) })),
    schoolDays: Number(days[0]?.n ?? 0),
  };
}

/** One student's present / absent counts per month for the last `months` months (newest first). */
export async function studentMonths(tx: Tx, studentId: number, thisMonth: string, months = 6) {
  const first = shiftMonth(thisMonth, -(months - 1));
  const rows = await tx.$queryRaw<{ month: string; present: bigint; absent: bigint }[]>`
    SELECT to_char(date, 'YYYY-MM') AS month,
           count(*) FILTER (WHERE status = 'PRESENT') AS present,
           count(*) FILTER (WHERE status = 'ABSENT') AS absent
      FROM attendance
     WHERE student_id = ${studentId} AND date >= ${dateOnlyToDb(`${first}-01`)}::date
     GROUP BY 1`;
  const by = new Map(rows.map((r) => [r.month, r]));
  return Array.from({ length: months }, (_, i) => {
    const m = shiftMonth(thisMonth, -i);
    const r = by.get(m);
    return { month: m, present: Number(r?.present ?? 0), absent: Number(r?.absent ?? 0) };
  });
}
