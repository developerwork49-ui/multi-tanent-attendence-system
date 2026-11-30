import type { Tx } from "@/lib/db-scope";

/*
 * Attendance storage: ONE row per student per MONTH (table attendance_months).
 *
 *   days_data  {"1": "P", "2": "A", ...}            day of month -> P / A
 *   days_meta  {"1": [1764567600, "qr"], ...}       day -> [marked at (Unix
 *              seconds), "qr" | "manual" | "auto", marked by user id?]
 *
 * Every read and write of attendance goes through this file, and EVERY
 * query names the school explicitly (school_id = ...), on top of Row-Level
 * Security. Dates are school-local "YYYY-MM-DD" strings.
 *
 * No Next.js imports, so scripts and tests can use it.
 */

export type MarkStatus = "PRESENT" | "ABSENT";
/** QR_SCAN = card scan; MANUAL = by hand or found by search; AUTO = "not scanned" absent from closing the day. */
export type MarkSource = "QR_SCAN" | "MANUAL" | "AUTO";
export type DayMark = { status: MarkStatus; source: MarkSource; markedAt: Date; markedById: number | null };
/** Short form used by the register screens. */
export type Mark = "P" | "A";

const SOURCE_CODE: Record<MarkSource, string> = { QR_SCAN: "qr", MANUAL: "manual", AUTO: "auto" };
const CODE_SOURCE: Record<string, MarkSource> = { qr: "QR_SCAN", manual: "MANUAL", auto: "AUTO" };

/** "2026-11-05" -> "2026-11" */
export const monthOf = (date: string) => date.slice(0, 7);
/** "2026-11-05" -> "5" (the JSON key) */
export const dayKey = (date: string) => String(Number(date.slice(8, 10)));
/** ("2026-11", "5") -> "2026-11-05" */
export const dateOf = (month: string, day: string | number) => `${month}-${String(day).padStart(2, "0")}`;

export const toMark = (status: MarkStatus): Mark => (status === "PRESENT" ? "P" : "A");

/** One day of a month row, decoded. Null when the day has no (valid) mark. */
export function decodeMark(status: unknown, meta: unknown): DayMark | null {
  if (status !== "P" && status !== "A") return null;
  const m = Array.isArray(meta) ? meta : [];
  return {
    status: status === "P" ? "PRESENT" : "ABSENT",
    source: CODE_SOURCE[String(m[1])] ?? "MANUAL",
    markedAt: new Date(Number(m[0] ?? 0) * 1000),
    markedById: typeof m[2] === "number" ? m[2] : null,
  };
}

function encodeMeta(mark: DayMark): string {
  const meta: (number | string)[] = [Math.floor(mark.markedAt.getTime() / 1000), SOURCE_CODE[mark.source]];
  if (mark.markedById !== null) meta.push(mark.markedById);
  return JSON.stringify(meta);
}

type Json = Record<string, unknown>;
/** Every marked day of one month row, decoded (day number -> mark). */
export function decodeMonth(daysData: unknown, daysMeta: unknown): Map<number, DayMark> {
  const data = (daysData ?? {}) as Json;
  const meta = (daysMeta ?? {}) as Json;
  const out = new Map<number, DayMark>();
  for (const [day, status] of Object.entries(data)) {
    const m = decodeMark(status, meta[day]);
    if (m) out.set(Number(day), m);
  }
  return out;
}

// ---------------------------------------------------------------------
//  One student, one day
// ---------------------------------------------------------------------

/**
 * Reads one day's mark. `lock` also locks the student's month row until
 * the transaction ends (if the row exists), so read-then-write is safe.
 */
export async function readMark(tx: Tx, schoolId: number, studentId: number, date: string, opts?: { lock?: boolean }): Promise<DayMark | null> {
  const month = monthOf(date);
  const day = dayKey(date);
  const rows = opts?.lock
    ? await tx.$queryRaw<{ s: unknown; m: unknown }[]>`
        SELECT days_data -> ${day}::text AS s, days_meta -> ${day}::text AS m FROM attendance_months
         WHERE school_id = ${schoolId} AND student_id = ${studentId} AND month = ${month} FOR UPDATE`
    : await tx.$queryRaw<{ s: unknown; m: unknown }[]>`
        SELECT days_data -> ${day}::text AS s, days_meta -> ${day}::text AS m FROM attendance_months
         WHERE school_id = ${schoolId} AND student_id = ${studentId} AND month = ${month}`;
  return rows.length ? decodeMark(rows[0].s, rows[0].m) : null;
}

/**
 * Adds a mark ONLY if the day has none yet. Returns true when it was added.
 * Either way the student's month row is locked until the transaction ends
 * (ON CONFLICT DO UPDATE locks the existing row even when it changes
 * nothing), so a follow-up readMark/writeMark is safe.
 */
export async function addMarkIfEmpty(tx: Tx, schoolId: number, studentId: number, date: string, mark: DayMark): Promise<boolean> {
  const month = monthOf(date);
  const day = dayKey(date);
  const rows = await tx.$queryRaw<{ ok: number }[]>`
    INSERT INTO attendance_months AS m (student_id, month, school_id, days_data, days_meta)
    VALUES (${studentId}, ${month}, ${schoolId}, jsonb_build_object(${day}::text, ${toMark(mark.status)}::text), jsonb_build_object(${day}::text, ${encodeMeta(mark)}::jsonb))
    ON CONFLICT (student_id, month) DO UPDATE
      SET days_data = m.days_data || EXCLUDED.days_data,
          days_meta = m.days_meta || EXCLUDED.days_meta
      WHERE m.school_id = ${schoolId} AND m.days_data -> ${day}::text IS NULL
    RETURNING 1 AS ok`;
  return rows.length > 0;
}

/** Sets (or with null: removes) one day's mark. */
export async function writeMark(tx: Tx, schoolId: number, studentId: number, date: string, mark: DayMark | null): Promise<void> {
  const month = monthOf(date);
  const day = dayKey(date);
  if (mark) {
    await tx.$executeRaw`
      INSERT INTO attendance_months AS m (student_id, month, school_id, days_data, days_meta)
      VALUES (${studentId}, ${month}, ${schoolId}, jsonb_build_object(${day}::text, ${toMark(mark.status)}::text), jsonb_build_object(${day}::text, ${encodeMeta(mark)}::jsonb))
      ON CONFLICT (student_id, month) DO UPDATE
        SET days_data = m.days_data || EXCLUDED.days_data,
            days_meta = m.days_meta || EXCLUDED.days_meta
        WHERE m.school_id = ${schoolId}`;
    return;
  }
  await tx.$executeRaw`
    UPDATE attendance_months SET days_data = days_data - ${day}::text, days_meta = days_meta - ${day}::text
     WHERE school_id = ${schoolId} AND student_id = ${studentId} AND month = ${month}`;
  await tx.$executeRaw`
    DELETE FROM attendance_months
     WHERE school_id = ${schoolId} AND student_id = ${studentId} AND month = ${month} AND days_data = '{}'::jsonb`;
}

// ---------------------------------------------------------------------
//  Whole school, one day
// ---------------------------------------------------------------------

/**
 * Marks ABSENT (source AUTO) every active student of the school who has
 * no mark on `date` yet. Optionally one class only, and/or only students
 * enrolled before `createdBefore`. Returns how many were marked.
 */
export async function markUnmarkedAbsent(
  tx: Tx,
  opts: { schoolId: number; date: string; byUserId: number | null; classId?: number | null; createdBefore?: Date | null },
): Promise<number> {
  const month = monthOf(opts.date);
  const day = dayKey(opts.date);
  const meta = encodeMeta({ status: "ABSENT", source: "AUTO", markedAt: new Date(), markedById: opts.byUserId });
  const classId = opts.classId ?? null;
  const before = opts.createdBefore ?? null;
  const rows = await tx.$queryRaw<{ n: number }[]>`
    WITH marked AS (
      INSERT INTO attendance_months AS m (student_id, month, school_id, days_data, days_meta)
      SELECT s.id, ${month}, s.school_id, jsonb_build_object(${day}::text, 'A'::text), jsonb_build_object(${day}::text, ${meta}::jsonb)
        FROM students s
       WHERE s.school_id = ${opts.schoolId} AND s.status = 'ACTIVE'
         AND (${classId}::int IS NULL OR s.class_group_id = ${classId}::int)
         AND (${before}::timestamptz IS NULL OR s.created_at < ${before}::timestamptz)
      ON CONFLICT (student_id, month) DO UPDATE
        SET days_data = m.days_data || EXCLUDED.days_data,
            days_meta = m.days_meta || EXCLUDED.days_meta
        WHERE m.school_id = ${opts.schoolId} AND m.days_data -> ${day}::text IS NULL
      RETURNING 1
    )
    SELECT count(*)::int AS n FROM marked`;
  return rows[0]?.n ?? 0;
}

/** Removes the automatic ("not scanned") absents of one day. Manual marks and scans stay. */
export async function removeAutoAbsents(tx: Tx, schoolId: number, date: string): Promise<number> {
  const month = monthOf(date);
  const day = dayKey(date);
  const rows = await tx.$queryRaw<{ n: number }[]>`
    WITH changed AS (
      UPDATE attendance_months SET days_data = days_data - ${day}::text, days_meta = days_meta - ${day}::text
       WHERE school_id = ${schoolId} AND month = ${month}
         AND days_data ->> ${day}::text = 'A' AND days_meta -> ${day}::text ->> 1 = 'auto'
      RETURNING 1
    )
    SELECT count(*)::int AS n FROM changed`;
  await tx.$executeRaw`DELETE FROM attendance_months WHERE school_id = ${schoolId} AND month = ${month} AND days_data = '{}'::jsonb`;
  return rows[0]?.n ?? 0;
}

/** Present / absent counts of the school on one day. */
export async function dayCounts(tx: Tx, schoolId: number, date: string): Promise<{ present: number; absent: number }> {
  const day = dayKey(date);
  const [r] = await tx.$queryRaw<{ p: number; a: number }[]>`
    SELECT count(*) FILTER (WHERE days_data ->> ${day}::text = 'P')::int AS p,
           count(*) FILTER (WHERE days_data ->> ${day}::text = 'A')::int AS a
      FROM attendance_months WHERE school_id = ${schoolId} AND month = ${monthOf(date)}`;
  return { present: r?.p ?? 0, absent: r?.a ?? 0 };
}

/** Number of students marked PRESENT per day, for days from..to (inclusive). Days without anyone present are left out. */
export async function presentPerDay(tx: Tx, schoolId: number, from: string, to: string): Promise<Map<string, number>> {
  const rows = await tx.$queryRaw<{ month: string; day: string; n: number }[]>`
    SELECT m.month, e.key AS day, count(*)::int AS n
      FROM attendance_months m, jsonb_each_text(m.days_data) e
     WHERE m.school_id = ${schoolId} AND m.month >= ${monthOf(from)} AND m.month <= ${monthOf(to)} AND e.value = 'P'
     GROUP BY m.month, e.key`;
  const out = new Map<string, number>();
  for (const r of rows) {
    const date = dateOf(r.month, r.day);
    if (date >= from && date <= to) out.set(date, r.n);
  }
  return out;
}

/** Latest arrivals (PRESENT marks) of one day, newest first. */
export async function latestArrivals(tx: Tx, schoolId: number, date: string, limit: number): Promise<{ studentId: number; mark: DayMark }[]> {
  const day = dayKey(date);
  const rows = await tx.$queryRaw<{ student_id: number; s: unknown; m: unknown }[]>`
    SELECT student_id, days_data -> ${day}::text AS s, days_meta -> ${day}::text AS m
      FROM attendance_months
     WHERE school_id = ${schoolId} AND month = ${monthOf(date)} AND days_data ->> ${day}::text = 'P'
     ORDER BY (days_meta -> ${day}::text ->> 0)::bigint DESC NULLS LAST, student_id
     LIMIT ${limit}`;
  return rows.flatMap((r) => {
    const mark = decodeMark(r.s, r.m);
    return mark ? [{ studentId: r.student_id, mark }] : [];
  });
}

// ---------------------------------------------------------------------
//  Months
// ---------------------------------------------------------------------

/** One month of marks for the school (optionally only some students): studentId -> day -> mark. */
export async function monthMarks(tx: Tx, schoolId: number, month: string, studentIds?: number[]): Promise<Map<number, Map<number, DayMark>>> {
  if (studentIds && studentIds.length === 0) return new Map();
  const rows = await tx.attendanceMonth.findMany({
    where: { schoolId, month, ...(studentIds && { studentId: { in: studentIds } }) },
    select: { studentId: true, daysData: true, daysMeta: true },
  });
  return new Map(rows.map((r) => [r.studentId, decodeMonth(r.daysData, r.daysMeta)]));
}

/** One student's marks, newest month first (`months` = how many month rows at most). */
export async function studentHistory(tx: Tx, schoolId: number, studentId: number, months?: number): Promise<{ date: string; mark: DayMark }[]> {
  const rows = await tx.attendanceMonth.findMany({
    where: { schoolId, studentId },
    orderBy: { month: "desc" },
    ...(months && { take: months }),
    select: { month: true, daysData: true, daysMeta: true },
  });
  const out: { date: string; mark: DayMark }[] = [];
  for (const r of rows) for (const [day, mark] of decodeMonth(r.daysData, r.daysMeta)) out.push({ date: dateOf(r.month, day), mark });
  return out.sort((a, b) => b.date.localeCompare(a.date));
}

/** Total marks of one school (for the delete-school summary). */
export async function countSchoolMarks(tx: Tx, schoolId: number): Promise<number> {
  const [r] = await tx.$queryRaw<{ n: number }[]>`
    SELECT coalesce(sum((SELECT count(*) FROM jsonb_object_keys(days_data))), 0)::int AS n
      FROM attendance_months WHERE school_id = ${schoolId}`;
  return r?.n ?? 0;
}
