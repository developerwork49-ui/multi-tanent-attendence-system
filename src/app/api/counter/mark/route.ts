import { counterDb } from "@/lib/db";
import { counterApi, json } from "@/lib/counter-api";
import { markArrival } from "@/lib/attendance-marking";
import { insertAudit } from "@/lib/audit";
import { addDays, dateOnlyToDb, isDateOnly, todayInZone } from "@/lib/dates";
import { COUNTER_EDIT_DAYS } from "@/lib/scan-types";
import { tokenFromScan } from "@/lib/students";

type Body =
  | { type: "scan"; code: string }
  | { type: "arrive"; studentId: number }
  | { type: "set"; studentId: number; date: string; status: "P" | "A" | null };

/**
 * Counter actions:
 *   scan   - a card was scanned: mark present (attendance window applies)
 *   arrive - a student without a card, found by search: mark present (window applies)
 *   set    - correct one register cell: P, A or empty (the last COUNTER_EDIT_DAYS days)
 */
export async function POST(req: Request) {
  const auth = await counterApi(req);
  if ("response" in auth) return auth.response;
  const { user } = auth;
  const tz = user.school.timezone;
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return json({ ok: false, error: "Invalid request." }, 400);
  }
  const id = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);

  if (body?.type === "scan" || body?.type === "arrive") {
    let by: { qrToken: string } | { studentId: number };
    if (body.type === "scan") {
      const token = typeof body.code === "string" && body.code.length <= 200 ? tokenFromScan(body.code) : null;
      if (!token) return json({ ok: true, date: todayInZone(tz), result: { kind: "invalid" } });
      by = { qrToken: token };
    } else {
      const sid = id(body.studentId);
      if (!sid) return json({ ok: false, error: "Invalid request." }, 400);
      by = { studentId: sid };
    }
    const result = await counterDb(user, (tx) =>
      markArrival(tx, { schoolId: user.school.id, timezone: tz, by, source: body.type === "scan" ? "QR_SCAN" : "MANUAL", markedById: user.id }),
    );
    return json({ ok: true, date: todayInZone(tz), result });
  }

  if (body?.type === "set") {
    const sid = id(body.studentId);
    const status: "PRESENT" | "ABSENT" | null | undefined = body.status === "P" ? "PRESENT" : body.status === "A" ? "ABSENT" : body.status === null ? null : undefined;
    if (!sid || typeof body.date !== "string" || !isDateOnly(body.date) || status === undefined) return json({ ok: false, error: "Invalid request." }, 400);
    if (body.date > todayInZone(tz)) return json({ ok: false, error: "You can’t mark attendance for a future day." }, 400);
    if (body.date < addDays(todayInZone(tz), -COUNTER_EDIT_DAYS)) {
      return json({ ok: false, error: `The counter can correct the last ${COUNTER_EDIT_DAYS} days only. Ask the School Admin to change older days.` }, 403);
    }
    const day = dateOnlyToDb(body.date);
    const out = await counterDb(user, async (tx) => {
      const s = await tx.student.findUnique({ where: { id: sid }, select: { id: true } });
      if (!s) return { ok: false, error: "Student not found." };
      const key = { studentId_date: { studentId: sid, date: day } };
      const before = await tx.attendance.findUnique({ where: key, select: { status: true } });
      if ((before?.status ?? null) === status) return { ok: true };
      if (status === null) await tx.attendance.delete({ where: key });
      else {
        const data = { status, source: "MANUAL" as const, markedAt: new Date(), markedById: user.id };
        await tx.attendance.upsert({ where: key, create: { studentId: sid, date: day, schoolId: user.school.id, ...data }, update: data });
      }
      await insertAudit(tx, {
        action: "attendance.update",
        schoolId: user.school.id,
        actorUserId: user.id,
        entityType: "attendance",
        entityId: `${sid}:${body.date}`,
        details: { from: before?.status ?? null, to: status, by: "counter" },
      });
      return { ok: true };
    });
    return json(out, out.ok ? 200 : 404);
  }
  return json({ ok: false, error: "Invalid request." }, 400);
}
