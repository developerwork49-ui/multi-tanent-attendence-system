import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import type { Tx } from "@/lib/db";
import { daysOfMonth, weekday } from "@/lib/dates";
import { dateOf, monthMarks, presentPerDay, toMark, type Mark } from "@/lib/attendance-store";

export type { Mark };

export type RegisterFilters = {
  month: string; // YYYY-MM
  classId: number | "none" | null;
  q: string;
  includeInactive: boolean;
};

export type RegisterDay = { date: string; day: number; weekday: string; weekend: boolean; isToday: boolean; isFuture: boolean };

export type RegisterRow = {
  id: number;
  fullName: string;
  studentCode: string;
  className: string | null;
  active: boolean;
  marks: Record<string, Mark>;
  present: number;
  absent: number;
};

export type Register = {
  days: RegisterDay[];
  rows: RegisterRow[];
  total: number;
  /** Days this month (up to today) on which the school recorded any attendance. */
  schoolDays: number;
  dayTotals: Record<string, number>;
};

const WEEKDAY = ["S", "M", "T", "W", "T", "F", "S"];

export function studentWhere(f: RegisterFilters): Prisma.StudentWhereInput {
  return {
    ...(f.includeInactive ? {} : { status: "ACTIVE" }),
    ...(f.classId === "none" ? { classGroupId: null } : f.classId ? { classGroupId: f.classId } : {}),
    ...(f.q && { OR: [{ fullName: { contains: f.q, mode: "insensitive" } }, { studentCode: { contains: f.q, mode: "insensitive" } }] }),
  };
}

/**
 * Loads one month of the register (one attendance row per student for the
 * month). `page` = null loads every matching student (for export).
 */
export async function loadRegister(tx: Tx, schoolId: number, f: RegisterFilters, today: string, page: { skip: number; take: number } | null): Promise<Register> {
  const where = { schoolId, ...studentWhere(f) };
  const monthDays = daysOfMonth(f.month);

  const [total, students, presentDays] = await Promise.all([
    tx.student.count({ where }),
    tx.student.findMany({
      where,
      orderBy: [{ classGroup: { sortOrder: "asc" } }, { classGroup: { name: "asc" } }, { fullName: "asc" }, { id: "asc" }],
      ...(page ?? {}),
      select: { id: true, fullName: true, studentCode: true, status: true, classGroup: { select: { name: true } } },
    }),
    presentPerDay(tx, schoolId, monthDays[0], monthDays[monthDays.length - 1]),
  ]);
  const marks = await monthMarks(
    tx,
    schoolId,
    f.month,
    students.map((s) => s.id),
  );

  const days = monthDays.map((date) => ({
    date,
    day: Number(date.slice(8)),
    weekday: WEEKDAY[weekday(date)],
    weekend: weekday(date) === 0 || weekday(date) === 6,
    isToday: date === today,
    isFuture: date > today,
  }));

  const byStudent = new Map<number, Record<string, Mark>>();
  const dayTotals: Record<string, number> = {};
  for (const [studentId, month] of marks) {
    const m: Record<string, Mark> = {};
    for (const [day, mark] of month) {
      const d = dateOf(f.month, day);
      m[d] = toMark(mark.status);
      if (mark.status === "PRESENT") dayTotals[d] = (dayTotals[d] ?? 0) + 1;
    }
    byStudent.set(studentId, m);
  }

  const rows = students.map((s) => {
    const marks = byStudent.get(s.id) ?? {};
    const values = Object.values(marks);
    return {
      id: s.id,
      fullName: s.fullName,
      studentCode: s.studentCode,
      className: s.classGroup?.name ?? null,
      active: s.status === "ACTIVE",
      marks,
      present: values.filter((v) => v === "P").length,
      absent: values.filter((v) => v === "A").length,
    };
  });

  return { days, rows, total, dayTotals, schoolDays: [...presentDays.keys()].filter((d) => d <= today).length };
}
