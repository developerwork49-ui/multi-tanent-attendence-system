import { todayInZone, weekday } from "@/lib/dates";

/*
 * The school's daily attendance window (set by the School Admin).
 *
 *   before start          -> scanning not open yet
 *   start .. end          -> Present
 *   end .. end + grace    -> still Present (late; the arrival time is kept)
 *   after end + grace     -> closed: the day can be finalized
 *   not a school day      -> no scanning
 *
 * No start/end set = no window: scanning is open all day (as before).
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

/** 480 -> "08:00". */
export function fmtMinute(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** "08:30" -> 510; null for anything else. */
export function parseTime(v: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(v.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Minutes since midnight in the school's time zone. */
export function minuteInZone(timeZone: string, at = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).formatToParts(at);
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

/** Short description, e.g. "08:00 – 09:00 (+30 min grace), Monday–Friday". */
export function describeSchedule(s: Schedule): string {
  const days = WEEKDAY_NAMES.filter((_, i) => s.workingDays & (1 << i)).map((d) => d.slice(0, 3));
  const window = s.startMinute === null || s.endMinute === null ? "No time window" : `${fmtMinute(s.startMinute)} – ${fmtMinute(s.endMinute)} (+${s.graceMinutes} min grace)`;
  return `${window} · ${days.join(", ")}`;
}
