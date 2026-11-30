import { counterDb } from "@/lib/db";
import { counterApi, json } from "@/lib/counter-api";
import { isMonth, timeInZone, todayInZone } from "@/lib/dates";
import { monthMarks, toMark } from "@/lib/attendance-store";

/** One month of attendance marks for the whole school, compact: [studentId, day, "P"|"A", "HH:MM", 1 = automatic absent]. */
export async function GET(req: Request) {
  const auth = await counterApi(req);
  if ("response" in auth) return auth.response;
  const { user } = auth;
  const tz = user.school.timezone;
  const param = new URL(req.url).searchParams.get("month") ?? "";
  const month = isMonth(param) ? param : todayInZone(tz).slice(0, 7);
  // One row per student for the month, of the counter's own school only.
  const byStudent = await counterDb(user, (tx) => monthMarks(tx, user.school.id, month));
  const marks: [number, number, "P" | "A", string, number][] = [];
  for (const [studentId, days] of byStudent) {
    for (const [day, m] of days) marks.push([studentId, day, toMark(m.status), timeInZone(m.markedAt, tz), m.source === "AUTO" ? 1 : 0]);
  }
  return json({ ok: true, month, marks });
}
