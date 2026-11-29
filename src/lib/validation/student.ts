import { z } from "zod";

/** GR number (General Register / admission number): letters, digits and - / _ . (no spaces at the ends). */
export const STUDENT_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9\-/_. ]{0,48}[A-Za-z0-9]$|^[A-Za-z0-9]$/;

export const studentCode = z
  .string()
  .trim()
  .min(1, "Enter the GR number.")
  .max(50, "Must be at most 50 characters.")
  .regex(STUDENT_CODE_PATTERN, "Use letters, numbers and - / _ . only.");

export const studentName = z
  .string()
  .trim()
  .transform((v) => v.replace(/\s+/g, " "))
  .pipe(z.string().min(2, "Enter the student's full name.").max(200, "Must be at most 200 characters."));

const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Must be at most ${max} characters.`)
    .transform((v) => (v === "" ? null : v.replace(/\s+/g, " ")));

/** Roll number within a class section: letters, digits, - / (e.g. "12", "A-07"). */
export const rollNo = z
  .string()
  .trim()
  .max(20, "Must be at most 20 characters.")
  .refine((v) => v === "" || /^[A-Za-z0-9][A-Za-z0-9\-/]*$/.test(v), "Use letters, numbers, - and / only.")
  .transform((v) => (v === "" ? null : v));

export const guardianPhone = z
  .string()
  .trim()
  .max(40, "Must be at most 40 characters.")
  .refine((v) => v === "" || (/^\+?[\d\s\-()]+$/.test(v) && (v.match(/\d/g)?.length ?? 0) >= 7), "Enter a valid phone number.")
  .transform((v) => (v === "" ? null : v));

/** CNIC / B-Form: 13 digits, typed with or without dashes; saved as 12345-1234567-1. */
export const cnic = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, ""))
  .refine((v) => v !== "", "Enter the CNIC / B-Form number.")
  .refine((v) => /^\d{13}$/.test(v), "Enter the 13 digits, like 12345-1234567-1.")
  .transform((v) => `${v.slice(0, 5)}-${v.slice(5, 12)}-${v.slice(12)}`);

/** Same rule without zod (e.g. in the browser): normalized CNIC or null. */
export function normalizeCnic(raw: string): string | null {
  const r = cnic.safeParse(raw);
  return r.success ? r.data : null;
}

export const studentSchema = z.object({
  studentCode,
  fullName: studentName,
  cnic,
  classGroupId: z
    .string()
    .trim()
    .refine((v) => v === "" || /^\d{1,9}$/.test(v), "Choose a class.")
    .transform((v) => (v === "" ? null : Number(v))),
  rollNo,
  guardianName: optional(200),
  guardianPhone,
  gender: z.enum(["", "MALE", "FEMALE", "OTHER"], { error: "Choose a gender." }).transform((v) => (v === "" ? null : v)),
  dateOfBirth: z
    .string()
    .trim()
    .refine((v) => v === "" || (/^\d{4}-\d{2}-\d{2}$/.test(v) && v >= "1950-01-01" && v <= "2100-01-01"), "Enter a valid date.")
    .transform((v) => (v === "" ? null : v)),
});

export const className = z
  .string()
  .trim()
  .transform((v) => v.replace(/\s+/g, " "))
  .pipe(z.string().min(1, "Enter a class name.").max(100, "Must be at most 100 characters."));

export const sectionName = z
  .string()
  .trim()
  .transform((v) => v.replace(/\s+/g, " "))
  .pipe(z.string().max(50, "Must be at most 50 characters.").refine((v) => !v.includes(" - "), "A section name can't contain \" - \"."))
  .transform((v) => (v === "" ? null : v));

export const classSchema = z.object({
  /** The class / grade, e.g. "Grade 5". */
  grade: className.refine((v) => v.length <= 100 && !/ - $/.test(v), "Enter a class name."),
  /** Optional section, e.g. "A". */
  section: sectionName,
  sortOrder: z
    .string()
    .trim()
    .transform((v) => (v === "" ? 0 : Number(v)))
    .pipe(z.number({ error: "Enter a number." }).int("Use a whole number.").min(-9999).max(9999)),
});
