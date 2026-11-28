import { z } from "zod";
import { STUDENT_CODE_PATTERN } from "@/lib/validation/student";

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Must be at most ${max} characters.`)
    .transform((v) => (v === "" ? null : v.replace(/\s+/g, " ")));

export const teacherSchema = z.object({
  fullName: z
    .string()
    .trim()
    .transform((v) => v.replace(/\s+/g, " "))
    .pipe(z.string().min(2, "Enter the teacher's full name.").max(200, "Must be at most 200 characters.")),
  employeeCode: z
    .string()
    .trim()
    .max(50, "Must be at most 50 characters.")
    .refine((v) => v === "" || STUDENT_CODE_PATTERN.test(v), "Use letters, numbers and - / _ . only.")
    .transform((v) => (v === "" ? null : v)),
  phone: z
    .string()
    .trim()
    .max(40, "Must be at most 40 characters.")
    .refine((v) => v === "" || (/^\+?[\d\s\-()]+$/.test(v) && (v.match(/\d/g)?.length ?? 0) >= 7), "Enter a valid phone number.")
    .transform((v) => (v === "" ? null : v)),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .transform((v) => (v === "" ? null : v))
    .pipe(z.email("Enter a valid email address.").max(254).nullable()),
  subjects: optional(300),
  qualification: optional(200),
  classGroupId: z
    .string()
    .trim()
    .refine((v) => v === "" || /^\d{1,9}$/.test(v), "Choose a class.")
    .transform((v) => (v === "" ? null : Number(v))),
  joinedOn: z
    .string()
    .trim()
    .refine((v) => v === "" || /^\d{4}-\d{2}-\d{2}$/.test(v), "Enter a valid date.")
    .transform((v) => (v === "" ? null : v)),
  notes: optional(1000),
});

export const TEACHER_FIELDS = ["fullName", "employeeCode", "phone", "email", "subjects", "qualification", "classGroupId", "joinedOn", "notes"] as const;
