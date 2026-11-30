import "server-only";
import type { Tx } from "@/lib/db";
import { shiftMonth } from "@/lib/dates";
import { dayKey, monthOf } from "@/lib/attendance-store";

/*
 * Attendance reports for one school (run inside that school's scope).
 * Attendance is one row per student per MONTH (attendance_months), with the
 * days in a JSON object: {"1": "P", "2": "A", ...}. Every query names the
 * school explicitly, on top of Row-Level Security.
 */

export type ClassDay = { classGroupId: number | null; active: number; present: number; absent: number };

/** Per class section: active students and present / absent marks on `date`. */
export async function dailyByClass(tx: Tx, schoolId: number, date: string): Promise<ClassDay[]> {
  const day = dayKey(date);
  const rows = await tx.$queryRaw<{ class_group_id: number | null; active: bigint; present: bigint; absent: bigint }[]>`
    SELECT s.class_group_id,
           count(*) AS active,
           count(*) FILTER (WHERE m.days_data ->> ${day}::text = 'P') AS present,
           count(*) FILTER (WHERE m.days_data ->> ${day}::text = 'A') AS absent
      FROM students s
      LEFT JOIN attendance_months m ON m.student_id = s.id AND m.school_id = s.school_id AND m.month = ${monthOf(date)}
     WHERE s.school_id = ${schoolId} AND s.status = 'ACTIVE'
     GROUP BY s.class_group_id`;
  return rows.map((r) => ({ classGroupId: r.class_group_id, active: Number(r.active), present: Number(r.present), absent: Number(r.absent) }));
}

export type Missing = { id: number; fullName: string; studentCode: string; rollNo: string | null; className: string | null; guardianPhone: string | null; status: "ABSENT" | null };

/** Active students who are absent or not marked on `date` (optionally one class). */
export async function missingOn(tx: Tx, schoolId: number, date: string, classGroupId: number | null, limit = 500): Promise<Missing[]> {
  const day = dayKey(date);
  const month = monthOf(date);
  const rows = await tx.$queryRaw<
    { id: number; full_name: string; student_code: string; roll_no: string | null; guardian_phone: string | null; class_name: string | null; mark: string | null }[]
  >`
    SELECT s.id, s.full_name, s.student_code, s.roll_no, s.guardian_phone, c.name AS class_name, m.days_data ->> ${day}::text AS mark
      FROM students s
      LEFT JOIN class_groups c ON c.id = s.class_group_id AND c.school_id = s.school_id
      LEFT JOIN attendance_months m ON m.student_id = s.id AND m.school_id = s.school_id AND m.month = ${month}
     WHERE s.school_id = ${schoolId} AND s.status = 'ACTIVE'
       AND (${classGroupId}::int IS NULL OR s.class_group_id = ${classGroupId}::int)
       AND (m.days_data ->> ${day}::text IS DISTINCT FROM 'P')
     ORDER BY c.sort_order ASC NULLS LAST, c.name ASC NULLS LAST, s.roll_no ASC NULLS LAST, s.full_name ASC
     LIMIT ${limit}`;
  return rows.map((r) => ({
    id: r.id,
    fullName: r.full_name,
    studentCode: r.student_code,
    rollNo: r.roll_no,
    guardianPhone: r.guardian_phone,
    className: r.class_name,
    status: r.mark === "A" ? "ABSENT" : null,
  }));
}

export type ClassMonth = { classGroupId: number | null; students: number; present: number; absent: number };

/** Per class section for one month: active students and their present / absent marks. */
export async function monthlyByClass(tx: Tx, schoolId: number, month: string): Promise<{ rows: ClassMonth[]; schoolDays: number }> {
  const [rows, days] = await Promise.all([
    tx.$queryRaw<{ class_group_id: number | null; students: bigint; present: bigint; absent: bigint }[]>`
      SELECT s.class_group_id,
             count(*) AS students,
             coalesce(sum(x.p), 0)::bigint AS present,
             coalesce(sum(x.a), 0)::bigint AS absent
        FROM students s
        LEFT JOIN attendance_months m ON m.student_id = s.id AND m.school_id = s.school_id AND m.month = ${month}
        LEFT JOIN LATERAL (
          SELECT count(*) FILTER (WHERE e.value = 'P') AS p, count(*) FILTER (WHERE e.value = 'A') AS a
            FROM jsonb_each_text(coalesce(m.days_data, '{}'::jsonb)) e
        ) x ON true
       WHERE s.school_id = ${schoolId} AND s.status = 'ACTIVE'
       GROUP BY s.class_group_id`,
    tx.$queryRaw<{ n: bigint }[]>`
      SELECT count(DISTINCT e.key) AS n
        FROM attendance_months m, jsonb_each_text(m.days_data) e
       WHERE m.school_id = ${schoolId} AND m.month = ${month} AND e.value = 'P'`,
  ]);
  return {
    rows: rows.map((r) => ({ classGroupId: r.class_group_id, students: Number(r.students), present: Number(r.present), absent: Number(r.absent) })),
    schoolDays: Number(days[0]?.n ?? 0),
  };
}

/** One student's present / absent counts per month for the last `months` months (newest first). */
export async function studentMonths(tx: Tx, schoolId: number, studentId: number, thisMonth: string, months = 6) {
  const first = shiftMonth(thisMonth, -(months - 1));
  const rows = await tx.$queryRaw<{ month: string; present: bigint; absent: bigint }[]>`
    SELECT m.month,
           count(*) FILTER (WHERE e.value = 'P') AS present,
           count(*) FILTER (WHERE e.value = 'A') AS absent
      FROM attendance_months m, jsonb_each_text(m.days_data) e
     WHERE m.school_id = ${schoolId} AND m.student_id = ${studentId} AND m.month >= ${first}
     GROUP BY m.month`;
  const by = new Map(rows.map((r) => [r.month, r]));
  return Array.from({ length: months }, (_, i) => {
    const m = shiftMonth(thisMonth, -i);
    const r = by.get(m);
    return { month: m, present: Number(r?.present ?? 0), absent: Number(r?.absent ?? 0) };
  });
}
