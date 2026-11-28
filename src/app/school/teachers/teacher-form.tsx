"use client";

import { useActionState } from "react";
import type { FormState } from "@/lib/form";
import { Button, ButtonLink, Field, FormMessage, ariaFor, inputClass } from "@/components/ui";
import { saveTeacher } from "./actions";

export type TeacherValues = Record<"fullName" | "employeeCode" | "phone" | "email" | "subjects" | "qualification" | "classGroupId" | "joinedOn" | "notes", string>;

export const EMPTY_TEACHER: TeacherValues = { fullName: "", employeeCode: "", phone: "", email: "", subjects: "", qualification: "", classGroupId: "", joinedOn: "", notes: "" };

export function TeacherForm({ teacherId, initial, classes }: { teacherId?: number; initial: TeacherValues; classes: { id: number; name: string }[] }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveTeacher, undefined);
  const v = { ...initial, ...((state?.values as Record<string, string>) ?? {}) };
  const err = (k: string) => state?.fieldErrors?.[k]?.[0];
  const input = (name: keyof TeacherValues, label: string, opts: { required?: boolean; max: number; type?: string; hint?: string }) => (
    <Field label={label} htmlFor={name} required={opts.required} error={err(name)} hint={opts.hint}>
      <input id={name} name={name} type={opts.type ?? "text"} maxLength={opts.max} defaultValue={v[name]} className={inputClass} {...ariaFor(err(name), name)} />
    </Field>
  );
  return (
    <form action={action} className="space-y-6" noValidate>
      {teacherId && <input type="hidden" name="teacherId" value={teacherId} />}
      <FormMessage state={state} />
      <div className="grid gap-4 sm:grid-cols-2">
        {input("fullName", "Full name", { required: true, max: 200 })}
        {input("employeeCode", "Staff number", { max: 50, hint: "Optional. Unique in your school." })}
        {input("phone", "Phone", { max: 40, type: "tel" })}
        {input("email", "Email", { max: 254, type: "email" })}
        {input("subjects", "Subjects", { max: 300, hint: "e.g. Mathematics, Science" })}
        {input("qualification", "Qualification", { max: 200 })}
        <Field label="Class teacher of" htmlFor="classGroupId" error={err("classGroupId")}>
          <select id="classGroupId" name="classGroupId" defaultValue={v.classGroupId} className={inputClass}>
            <option value="">Not a class teacher</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </Field>
        {input("joinedOn", "Joined on", { max: 10, type: "date" })}
        <div className="sm:col-span-2">
          <Field label="Notes" htmlFor="notes" error={err("notes")}>
            <textarea id="notes" name="notes" rows={2} maxLength={1000} defaultValue={v.notes} className={inputClass} />
          </Field>
        </div>
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : teacherId ? "Save changes" : "Add teacher"}
        </Button>
        <ButtonLink href="/school/teachers" variant="secondary">
          {teacherId ? "Back to list" : "Cancel"}
        </ButtonLink>
      </div>
    </form>
  );
}
