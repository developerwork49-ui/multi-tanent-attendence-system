"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { insertAudit } from "@/lib/audit";
import { hashPassword, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/auth/password";
import { destroyAllSessionsForUser, getClientIp } from "@/lib/auth/session";
import { invalid, readFields, toId, type FormState } from "@/lib/form";

/*
 * Counter logins of the School Admin's own school. The database only lets
 * a School Admin create or change COUNTER users of their own school (never
 * admins), see the counter_access migration.
 */

const password = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`)
  .max(PASSWORD_MAX_LENGTH);

const counterSchema = z.object({
  fullName: z.string().trim().min(2, "Enter a name, e.g. Main gate counter.").max(200),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a login ID like counter1@yourschool.com.").max(254)),
  password,
});

export async function addCounter(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const values = readFields(formData, ["fullName", "email", "password"] as const);
  const parsed = counterSchema.safeParse(values);
  const echo = { fullName: values.fullName, email: values.email };
  if (!parsed.success) return invalid(parsed.error, echo);
  const ip = await getClientIp();
  const passwordHash = await hashPassword(parsed.data.password);
  try {
    await schoolDb(user, async (tx) => {
      const u = await tx.user.create({
        data: { role: "COUNTER", schoolId: user.school.id, email: parsed.data.email, fullName: parsed.data.fullName, passwordHash },
        select: { id: true },
      });
      await insertAudit(tx, { action: "user.create_counter", schoolId: user.school.id, actorUserId: user.id, entityType: "user", entityId: u.id, details: { email: parsed.data.email }, ipAddress: ip });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const msg = "This login ID is already used by another account.";
      return { error: msg, fieldErrors: { email: [msg] }, values: echo };
    }
    console.error("addCounter failed", error);
    return { error: "Something went wrong. Nothing was saved.", values: echo };
  }
  refresh();
  return { ok: true, message: `Counter login ${parsed.data.email} created. Sign in with it on the counter computer.` };
}

export async function resetCounterPassword(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const userId = toId(formData.get("userId"));
  const parsed = password.safeParse(String(formData.get("password") ?? ""));
  if (!userId) return { error: "Invalid request." };
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const passwordHash = await hashPassword(parsed.data);
  const n = await schoolDb(user, async (tx) => {
    const r = await tx.user.updateMany({ where: { id: userId, role: "COUNTER" }, data: { passwordHash, passwordChangedAt: new Date(), failedLoginCount: 0, lockedUntil: null } });
    if (r.count) await insertAudit(tx, { action: "user.reset_password", schoolId: user.school.id, actorUserId: user.id, entityType: "user", entityId: userId });
    return r.count;
  });
  if (!n) return { error: "Counter login not found." };
  await destroyAllSessionsForUser(userId);
  refresh();
  return { ok: true, message: "Password changed. The counter must sign in again." };
}

export async function setCounterActive(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const userId = toId(formData.get("userId"));
  if (!userId) return { error: "Invalid request." };
  const isActive = formData.get("active") === "true";
  const n = await schoolDb(user, async (tx) => {
    const r = await tx.user.updateMany({ where: { id: userId, role: "COUNTER" }, data: { isActive } });
    if (r.count) await insertAudit(tx, { action: isActive ? "user.enable" : "user.disable", schoolId: user.school.id, actorUserId: user.id, entityType: "user", entityId: userId });
    return r.count;
  });
  if (!n) return { error: "Counter login not found." };
  if (!isActive) await destroyAllSessionsForUser(userId);
  refresh();
  return { ok: true, message: isActive ? "Counter login enabled." : "Counter login disabled and signed out." };
}

/** Retire a counter computer (lost, replaced): it then no longer holds up closing days. It comes back by itself if it connects again. */
export async function setDeviceActive(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const id = String(formData.get("deviceId") ?? "");
  if (!/^[0-9a-f-]{36}$/.test(id)) return { error: "Invalid request." };
  const isActive = formData.get("active") === "true";
  const n = await schoolDb(user, async (tx) => {
    const r = await tx.counterDevice.updateMany({ where: { id }, data: { isActive } });
    if (r.count) await insertAudit(tx, { action: isActive ? "device.activate" : "device.retire", schoolId: user.school.id, actorUserId: user.id, entityType: "counter_device", entityId: id });
    return r.count;
  });
  if (!n) return { error: "Computer not found." };
  refresh();
  return { ok: true, message: isActive ? "Computer back in use." : "Computer retired." };
}
