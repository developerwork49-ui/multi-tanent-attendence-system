import { dtf, todayInZone, weekday } from "@/lib/dates";

/*
 * The school's daily attendance window (set by the School Admin).
 *
 *   before start          -> scanning not open yet
 *   start .. end          -> Present
 *   end .. end + grace    -> still Present (late; the arrival time is kept)
 *   after end + grace     -> CLOSED: every scan is refused (hard block);
 *                            unscanned students are marked absent
 *                            automatically (see lib/finalize)
 *   not a school day      -> no scanning
 *
 * No start/end set = no window: scanning is open all day (as before).
 * Times are shown in 12-hour format ("8:30 AM").
 */

export type Schedule = {
  startMinute: number | null;
  endMinute: number | null;
  graceMinutes: number;
  /** Bit mask, bit 0 = Sunday ... bit 6 = Saturday. */
  workingDays: number;
};

/** Until a School Admin sets a schedule, nothing is restricted: every day, no time window. */
export const DEFAULT_SCHEDULE: Schedule = { startMinute: null, endMinute: null, graceMinutes: 30, workingDays: 127 };

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The message for a scan after the window (end + grace) has closed. */
export const WINDOW_CLOSED_MESSAGE = "Attendance window closed. Please contact the admin to update your attendance manually.";

export type Period = "AM" | "PM";

/** 510 -> { hour: 8, minute: 30, period: "AM" }; 0 -> 12:00 AM (midnight); 720 -> 12:00 PM (noon). */
export function to12h(m: number): { hour: number; minute: number; period: Period } {
  const h = Math.floor(m / 60) % 24;
  return { hour: h % 12 === 0 ? 12 : h % 12, minute: m % 60, period: h < 12 ? "AM" : "PM" };
}

/** 8, 30, "AM" -> 510; null when out of range. */
export function from12h(hour: number, minute: number, period: Period): number | null {
  if (!Number.isInteger(hour) || hour < 1 || hour > 12 || !Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  if (period !== "AM" && period !== "PM") return null;
  return ((hour % 12) + (period === "PM" ? 12 : 0)) * 60 + minute;
}

/** 510 -> "8:30 AM" (12-hour, as shown everywhere in the app). */
export function fmtMinute(m: number): string {
  const t = to12h(m);
  return `${t.hour}:${String(t.minute).padStart(2, "0")} ${t.period}`;
}

/** "8:30 AM", "8:30pm" or 24-hour "08:30" -> minutes since midnight; null for anything else. */
export function parseTime(v: string): number | null {
  const s = v.trim();
  const twelve = /^(\d{1,2}):([0-5]\d)\s*([AaPp])\.?\s*[Mm]\.?$/.exec(s);
  if (twelve) return from12h(Number(twelve[1]), Number(twelve[2]), twelve[3].toUpperCase() === "A" ? "AM" : "PM");
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(s);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Minutes since midnight in the school's time zone. */
export function minuteInZone(timeZone: string, at = new Date()): number {
  const parts = dtf("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).formatToParts(at);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h * 60 + m;
}

export function isSchoolDay(s: Schedule, dateOnly: string): boolean {
  return (s.workingDays & (1 << weekday(dateOnly))) !== 0;
}

export type WindowState =
  | { kind: "open" }
  | { kind: "late"; endsAt: string }
  | { kind: "before"; opensAt: string }
  | { kind: "closed"; closedAt: string }
  | { kind: "dayoff" };

export function windowState(s: Schedule, timeZone: string, at = new Date()): WindowState {
  if (!isSchoolDay(s, todayInZone(timeZone, at))) return { kind: "dayoff" };
  if (s.startMinute === null || s.endMinute === null) return { kind: "open" };
  const m = minuteInZone(timeZone, at);
  if (m < s.startMinute) return { kind: "before", opensAt: fmtMinute(s.startMinute) };
  if (m <= s.endMinute) return { kind: "open" };
  const close = Math.min(1439, s.endMinute + s.graceMinutes);
  if (m <= close) return { kind: "late", endsAt: fmtMinute(close) };
  return { kind: "closed", closedAt: fmtMinute(close) };
}

/** Short description, e.g. "8:00 AM – 9:00 AM (+30 min grace) · Mon, Tue". */
export function describeSchedule(s: Schedule): string {
  const days = WEEKDAY_NAMES.filter((_, i) => s.workingDays & (1 << i)).map((d) => d.slice(0, 3));
  const window = s.startMinute === null || s.endMinute === null ? "No time window" : `${fmtMinute(s.startMinute)} – ${fmtMinute(s.endMinute)} (+${s.graceMinutes} min grace)`;
  return `${window} · ${days.join(", ")}`;
}
