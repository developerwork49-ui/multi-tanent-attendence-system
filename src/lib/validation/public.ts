import { z } from "zod";

/* Validation for forms on the public website (anyone can submit these). */

const text = (label: string, max: number) =>
  z
    .string()
    .trim()
    .min(1, `Enter ${label}.`)
    .max(max, `Must be at most ${max} characters.`);

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Must be at most ${max} characters.`)
    .transform((v) => (v === "" ? null : v));

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, "Must be at most 254 characters.")
  .pipe(z.email("Enter a valid email address."));

/** Phone or WhatsApp number: digits with optional +, spaces, dashes, brackets (7-15 digits). */
const phone = z
  .string()
  .trim()
  .max(40, "Must be at most 40 characters.")
  .refine((v) => /^\+?[\d\s\-()]+$/.test(v) && (v.match(/\d/g)?.length ?? 0) >= 7 && (v.match(/\d/g)?.length ?? 0) <= 15, "Enter a valid phone number, e.g. +92 300 1234567.");

export const requestSchema = z.object({
  planId: z.string().regex(/^\d{1,9}$/, "Choose a plan.").transform(Number),
  schoolName: text("the school name", 200).refine((v) => v.length >= 2, "Enter the school name."),
  contactName: text("the contact person's name", 200),
  email,
  phone,
  city: optionalText(100),
  expectedStudents: z
    .string()
    .trim()
    .transform((v, ctx) => {
      if (v === "") return null;
      const n = Number(v.replace(/,/g, ""));
      if (!Number.isInteger(n) || n < 1 || n > 1_000_000) {
        ctx.addIssue({ code: "custom", message: "Enter a whole number, or leave empty." });
        return z.NEVER;
      }
      return n;
    }),
  message: optionalText(2000),
});

export const contactSchema = z.object({
  name: text("your name", 200),
  email,
  phone: z
    .string()
    .trim()
    .transform((v) => (v === "" ? null : v))
    .pipe(phone.nullable()),
  schoolName: optionalText(200),
  message: text("a message", 4000).refine((v) => v.length >= 5, "Please write a little more."),
});

export const REQUEST_FIELDS = ["planId", "schoolName", "contactName", "email", "phone", "city", "expectedStudents", "message"] as const;
export const CONTACT_FIELDS = ["name", "email", "phone", "schoolName", "message"] as const;

/** Hidden "website" field: people never fill it in, simple bots do. */
export const HONEYPOT_FIELD = "website";
