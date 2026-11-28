import { z } from "zod";
import { isDateOnly } from "@/lib/dates";
import { parseMoneyToMinor } from "@/lib/billing";
import { isValidTimeZone } from "@/lib/timezones";
import { SLUG_PATTERN } from "@/lib/slug";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/auth/password";

/* Validation for the request -> approval -> payment -> activation workflow. */

const optionalNote = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Must be at most ${max} characters.`)
    .transform((v) => (v === "" ? null : v));

const money = (allowZero: boolean) =>
  z.string().transform((v, ctx) => {
    const minor = parseMoneyToMinor(v);
    if (minor === null || (!allowZero && minor === 0)) {
      ctx.addIssue({ code: "custom", message: `Enter the amount like 2500 or 2500.50${allowZero ? "" : " (more than 0)"}.` });
      return z.NEVER;
    }
    return minor;
  });

const id = (msg: string) => z.string().regex(/^\d{1,9}$/, msg).transform(Number);

export const PAYMENT_METHODS = ["BANK_TRANSFER", "ONLINE", "CASH", "CHEQUE", "OTHER"] as const;

/** Super Admin approves a request (possibly with a different plan / amount). */
export const approveSchema = z.object({
  planId: id("Choose the plan to approve."),
  amount: money(true),
  note: optionalNote(1000),
});

/** Super Admin rejects a request or a payment: a reason is required (the customer sees it). */
export const rejectSchema = z.object({
  reason: z.string().trim().min(3, "Please give a short reason (the customer will see it).").max(1000, "Must be at most 1000 characters."),
});

/** Payment details sent by a customer / School Admin. */
export const paymentSchema = z.object({
  amount: money(false),
  method: z.enum(PAYMENT_METHODS, { error: "Choose how you paid." }),
  reference: z.string().trim().min(2, "Enter the transaction or receipt reference.").max(200, "Must be at most 200 characters."),
  paidOn: z.string().trim().refine(isDateOnly, "Enter the date you paid."),
  payerName: optionalNote(200),
  note: optionalNote(1000),
});

/** Details for creating a new school when its request is completed. */
export const activationSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .min(2, "Enter a short web name (at least 2 characters).")
    .max(80, "Must be at most 80 characters.")
    .regex(SLUG_PATTERN, "Use only lowercase letters, numbers and single hyphens (e.g. green-valley)."),
  timezone: z.string().refine(isValidTimeZone, "Choose the school's time zone."),
  adminName: z.string().trim().min(2, "Enter the admin's name.").max(200, "Must be at most 200 characters."),
  adminEmail: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address.").max(254)),
});

/** A School Admin asks for a different plan. */
export const upgradeSchema = z.object({
  planId: id("Choose a plan."),
  note: optionalNote(1000),
});

/** The new school's admin chooses a password from the private status link. */
export const setupPasswordSchema = z
  .object({
    password: z
      .string()
      .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters.`)
      .max(PASSWORD_MAX_LENGTH, `Must be at most ${PASSWORD_MAX_LENGTH} characters.`),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ["confirm"], message: "The two passwords do not match." });

/** A payment date can't be in the future (1 day of slack for time zones) or more than a year ago. */
export function paidOnProblem(paidOn: string, today: string): string | null {
  const t = new Date(`${today}T00:00:00Z`).getTime();
  const p = new Date(`${paidOn}T00:00:00Z`).getTime();
  if (p > t + 86_400_000) return "The payment date can't be in the future.";
  if (p < t - 366 * 86_400_000) return "The payment date is more than a year ago.";
  return null;
}
