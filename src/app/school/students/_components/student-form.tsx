"use client";

import { useActionState } from "react";
import Link from "next/link";
import { createStudent, updateStudent } from "../actions";
import type { FormState } from "@/lib/form";
import { Button, ButtonLink, Field, FormMessage, ariaFor, inputClass, linkClass } from "@/components/ui";

export type StudentFormValues = {
  studentCode: string;
  fullName: string;
  cnic: string;
  classGroupId: string;
  rollNo: string;
  guardianName: string;
  guardianPhone: string;
  gender: string;
  dateOfBirth: string;
};

export const EMPTY_STUDENT: StudentFormValues = {
  studentCode: "",
  fullName: "",
  cnic: "",
  classGroupId: "",
  rollNo: "",
  guardianName: "",
  guardianPhone: "",
  gender: "",
  dateOfBirth: "",
};

type Props = {
  studentId?: number;
  initial: StudentFormValues;
  classes: { id: number; name: string }[];
};

export function StudentForm({ studentId, initial, classes }: Props) {
  const [state, action, pending] = useActionState<FormState, FormData>(studentId ? updateStudent : createStudent, undefined);
  const v = { ...initial, ...((state?.values as Record<string, string>) ?? {}) };
  const err = (k: string) => state?.fieldErrors?.[k]?.[0];
  const text = (name: keyof StudentFormValues, label: string, opts: { required?: boolean; max: number; hint?: string; type?: string; auto?: string } = { max: 200 }) => (
    <Field label={label} htmlFor={name} required={opts.required} error={err(name)} hint={opts.hint}>
      <input
        id={name}
        name={name}
        type={opts.type ?? "text"}
        maxLength={opts.max}
        autoComplete={opts.auto ?? "off"}
        defaultValue={v[name]}
        className={inputClass}
        {...ariaFor(err(name), name)}
      />
    </Field>
  );

  return (
    <form action={action} className="space-y-6" noValidate>
      {studentId && <input type="hidden" name="studentId" value={studentId} />}
      <FormMessage state={state} />
      <div className="grid gap-4 sm:grid-cols-2">
        {text("fullName", "Full name", { required: true, max: 200 })}
        {text("studentCode", "GR No.", { required: true, max: 50, hint: "General Register number. Unique in your school; printed on the card." })}
        {text("cnic", "CNIC / B-Form No.", { required: true, max: 15, hint: "13 digits, e.g. 12345-1234567-1. With the date of birth, the student can make their own ID card." })}
        <Field label="Class" htmlFor="classGroupId" error={err("classGroupId")}>
          <select id="classGroupId" name="classGroupId" defaultValue={v.classGroupId} className={inputClass}>
            <option value="">No class</option>
            {classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          {classes.length === 0 && (
            <p className="mt-1 text-xs text-zinc-500">
              No classes yet —{" "}
              <Link href="/school/classes" className={linkClass}>
                add classes
              </Link>
              .
            </p>
          )}
        </Field>
        {text("rollNo", "Roll No.", { max: 20, hint: "Unique within the class section." })}
      </div>

      <fieldset className="grid gap-4 border-t border-zinc-100 pt-5 sm:grid-cols-2">
        <legend className="sr-only">More details</legend>
        {text("guardianName", "Father / guardian name", { max: 200 })}
        {text("guardianPhone", "Guardian phone", { max: 40, type: "tel" })}
        <Field label="Gender" htmlFor="gender" error={err("gender")}>
          <select id="gender" name="gender" defaultValue={v.gender} className={inputClass}>
            <option value="">Not set</option>
            <option value="MALE">Male</option>
            <option value="FEMALE">Female</option>
            <option value="OTHER">Other</option>
          </select>
        </Field>
        {text("dateOfBirth", "Date of birth", { max: 10, type: "date" })}
      </fieldset>

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : studentId ? "Save changes" : "Add student"}
        </Button>
        {!studentId && (
          <Button type="submit" name="addAnother" value="1" variant="secondary" disabled={pending}>
            Add and add another
          </Button>
        )}
        {!studentId && (
          <ButtonLink href="/school/students" variant="secondary">
            Cancel
          </ButtonLink>
        )}
      </div>
    </form>
  );
}
