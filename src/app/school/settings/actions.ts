"use server";

import { refresh } from "next/cache";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { insertAudit } from "@/lib/audit";
import { getClientIp } from "@/lib/auth/session";
import { invalid, readFields, type FormState } from "@/lib/form";
import { describeSchedule } from "@/lib/attendance-window";
import { profileSchema, scheduleSchema } from "@/lib/validation/school-settings";

/* A School Admin's own school settings (school_settings: own row only, enforced by the database). */

export async function saveProfile(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const values = readFields(formData, ["principalName", "phone", "email", "address", "website"] as const);
  const parsed = profileSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const ip = await getClientIp();
  await schoolDb(user, async (tx) => {
    await tx.schoolSettings.upsert({ where: { schoolId: user.school.id }, update: parsed.data, create: { schoolId: user.school.id, ...parsed.data } });
    await insertAudit(tx, { action: "school_settings.profile", schoolId: user.school.id, actorUserId: user.id, entityType: "school", entityId: user.school.id, ipAddress: ip });
  });
  refresh();
  return { ok: true, message: "School profile saved.", values };
}

export async function saveSchedule(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const f = readFields(formData, ["mode", "start", "end", "grace", "startHour", "startMinute", "startPeriod", "endHour", "endMinute", "endPeriod"] as const);
  // The form sends 12-hour parts (hour, minute, AM/PM); "start"/"end" text ("8:30 AM" or "08:30") is accepted too.
  const time = (p: "start" | "end") => {
    const [h, m, ap] = [f[`${p}Hour`], f[`${p}Minute`], f[`${p}Period`]];
    if (!h && !m && !ap) return f[p];
    return `${h}:${m.padStart(2, "0")} ${ap}`;
  };
  const allDay = f.mode === "allday";
  const values = { start: allDay ? "" : time("start"), end: allDay ? "" : time("end"), grace: f.grace };
  const days = formData.getAll("days").map(String);
  const parsed = scheduleSchema.safeParse({ ...values, days });
  if (!parsed.success) return invalid(parsed.error, values);
  const s = parsed.data;
  const data = { attendanceStartMinute: s.startMinute, attendanceEndMinute: s.endMinute, graceMinutes: s.graceMinutes, workingDays: s.workingDays };
  const ip = await getClientIp();
  await schoolDb(user, async (tx) => {
    await tx.schoolSettings.upsert({ where: { schoolId: user.school.id }, update: data, create: { schoolId: user.school.id, ...data } });
    await insertAudit(tx, {
      action: "school_settings.schedule",
      schoolId: user.school.id,
      actorUserId: user.id,
      entityType: "school",
      entityId: user.school.id,
      details: { schedule: describeSchedule(s) },
      ipAddress: ip,
    });
  });
  refresh();
  return { ok: true, message: `Attendance schedule saved: ${describeSchedule(s)}.` };
}
