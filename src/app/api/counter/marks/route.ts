import { counterDb } from "@/lib/db";
import { counterApi, json } from "@/lib/counter-api";
import { dateOnlyToDb, dbToDateOnly, isMonth, shiftMonth, timeInZone, todayInZone } from "@/lib/dates";

/** One month of attendance marks for the whole school, compact: [studentId, day, "P"|"A", "HH:MM", 1 = automatic absent]. */
export async function GET(req: Request) {
  const auth = await counterApi(req);
  if ("response" in auth) return auth.response;
  const { user } = auth;
  const tz = user.school.timezone;
  const param = new URL(req.url).searchParams.get("month") ?? "";
  const month = isMonth(param) ? param : todayInZone(tz).slice(0, 7);
  const rows = await counterDb(user, (tx) =>
    tx.attendance.findMany({
      where: { date: { gte: dateOnlyToDb(`${month}-01`), lt: dateOnlyToDb(`${shiftMonth(month, 1)}-01`) } },
      select: { studentId: true, date: true, status: true, markedAt: true, source: true },
    }),
  );
  return json({
    ok: true,
    month,
    marks: rows.map((r) => [r.studentId, Number(dbToDateOnly(r.date).slice(8)), r.status === "PRESENT" ? "P" : "A", timeInZone(r.markedAt, tz), r.source === "AUTO" ? 1 : 0]),
  });
}
