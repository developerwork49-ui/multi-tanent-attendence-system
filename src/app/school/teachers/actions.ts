"use server";

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { Prisma } from "@/generated/prisma/client";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { insertAudit } from "@/lib/audit";
import { getClientIp } from "@/lib/auth/session";
import { dateOnlyToDb } from "@/lib/dates";
import { invalid, readFields, toId, type FormState } from "@/lib/form";
import { TEACHER_FIELDS, teacherSchema } from "@/lib/validation/teacher";

/*
 * Teachers of a School Admin's own school. Row-Level Security makes every
 * other school's teachers invisible and unwritable.
 */

export async function saveTeacher(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const teacherId = formData.get("teacherId") ? toId(formData.get("teacherId")) : null;
  if (formData.get("teacherId") && !teacherId) return { error: "Invalid request." };
  const values = readFields(formData, TEACHER_FIELDS);
  const parsed = teacherSchema.safeParse(values);
  if (!parsed.success) return invalid(parsed.error, values);
  const t = parsed.data;
  const data = { ...t, joinedOn: t.joinedOn ? dateOnlyToDb(t.joinedOn) : null };
  const ip = await getClientIp();

  let id: number;
  try {
    const result = await schoolDb(user, async (tx) => {
      if (t.classGroupId !== null && !(await tx.classGroup.findUnique({ where: { id: t.classGroupId }, select: { id: true } }))) {
        return { error: "Choose a class from the list.", fieldErrors: { classGroupId: ["Choose a class from the list."] } } as FormState;
      }
      if (t.employeeCode) {
        const dup = await tx.teacher.findFirst({
          where: { employeeCode: { equals: t.employeeCode, mode: "insensitive" }, ...(teacherId && { id: { not: teacherId } }) },
          select: { fullName: true },
        });
        if (dup) {
          const msg = `This staff number is already used by ${dup.fullName}.`;
          return { error: msg, fieldErrors: { employeeCode: [msg] } } as FormState;
        }
      }
      if (teacherId) {
        const n = await tx.teacher.updateMany({ where: { id: teacherId }, data });
        if (n.count === 0) return { error: "Teacher not found." } as FormState;
      }
      const saved = teacherId ? { id: teacherId } : await tx.teacher.create({ data: { schoolId: user.school.id, ...data }, select: { id: true } });
      await insertAudit(tx, {
        action: teacherId ? "teacher.update" : "teacher.create",
        schoolId: user.school.id,
        actorUserId: user.id,
        entityType: "teacher",
        entityId: saved.id,
        details: { name: t.fullName },
        ipAddress: ip,
      });
      return saved.id;
    });
    if (typeof result !== "number") return { ...result, values };
    id = result;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { error: "This staff number is already in use.", values };
    }
    console.error("saveTeacher failed", error);
    return { error: "Something went wrong. Nothing was saved.", values };
  }
  if (teacherId) {
    refresh();
    return { ok: true, message: "Changes saved." };
  }
  redirect(`/school/teachers/${id}?created=1`);
}

export async function setTeacherActive(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const teacherId = toId(formData.get("teacherId"));
  if (!teacherId) return { error: "Invalid request." };
  const isActive = formData.get("active") === "true";
  const n = await schoolDb(user, async (tx) => {
    const r = await tx.teacher.updateMany({ where: { id: teacherId }, data: { isActive, ...(isActive ? {} : { classGroupId: null }) } });
    if (r.count) {
      await insertAudit(tx, { action: isActive ? "teacher.activate" : "teacher.deactivate", schoolId: user.school.id, actorUserId: user.id, entityType: "teacher", entityId: teacherId });
    }
    return r.count;
  });
  if (!n) return { error: "Teacher not found." };
  refresh();
  return { ok: true, message: isActive ? "Teacher is active again." : "Teacher marked as left. Their class-teacher role was cleared." };
}

export async function deleteTeacher(_prev: FormState, formData: FormData): Promise<FormState> {
  const user = await requireSchoolAdmin();
  const teacherId = toId(formData.get("teacherId"));
  if (!teacherId) return { error: "Invalid request." };
  const ok = await schoolDb(user, async (tx) => {
    const t = await tx.teacher.findUnique({ where: { id: teacherId }, select: { fullName: true } });
    if (!t) return false;
    await tx.teacher.delete({ where: { id: teacherId } });
    await insertAudit(tx, { action: "teacher.delete", schoolId: user.school.id, actorUserId: user.id, entityType: "teacher", entityId: teacherId, details: { name: t.fullName } });
    return true;
  });
  if (!ok) return { error: "Teacher not found." };
  redirect("/school/teachers?deleted=1");
}
