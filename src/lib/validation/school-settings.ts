import { z } from "zod";
import { parseTime } from "@/lib/attendance-window";

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Must be at most ${max} characters.`)
    .transform((v) => (v === "" ? null : v));

export const profileSchema = z.object({
  principalName: optional(200),
  phone: optional(40),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => (v === "" ? null : v))
    .pipe(z.email("Enter a valid email address.").max(254).nullable()),
  address: optional(500),
  website: optional(200),
});

/** Start/end as "8:30 AM" (or 24-hour "08:30"; both empty = no window), grace minutes, and ticked school days ("0".."6"). */
export const scheduleSchema = z
  .object({
    start: z.string().trim(),
    end: z.string().trim(),
    grace: z
      .string()
      .trim()
      .transform((v) => (v === "" ? 30 : Number(v)))
      .pipe(z.number({ error: "Enter minutes." }).int("Use whole minutes.").min(0, "Can't be negative.").max(240, "At most 240 minutes.")),
    days: z.array(z.string().regex(/^[0-6]$/)).min(1, "Choose at least one school day."),
  })
  .transform((v, ctx) => {
    if (v.start === "" && v.end === "") return { startMinute: null, endMinute: null, graceMinutes: v.grace, workingDays: mask(v.days) };
    const start = parseTime(v.start);
    const end = parseTime(v.end);
    if (start === null) ctx.addIssue({ code: "custom", path: ["start"], message: "Choose the start time: hour, minutes and AM or PM." });
    if (end === null) ctx.addIssue({ code: "custom", path: ["end"], message: "Choose the end time: hour, minutes and AM or PM." });
    if (start !== null && end !== null && end <= start) {
      ctx.addIssue({ code: "custom", path: ["end"], message: "The end time must be after the start time (check AM / PM)." });
    }
    if (start === null || end === null || end <= start) return z.NEVER;
    return { startMinute: start, endMinute: end, graceMinutes: v.grace, workingDays: mask(v.days) };
  });

function mask(days: string[]): number {
  return days.reduce((m, d) => m | (1 << Number(d)), 0);
}
