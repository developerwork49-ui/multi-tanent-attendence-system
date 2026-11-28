"use client";

import { useActionState } from "react";
import type { FormState } from "@/lib/form";
import { sendContactMessage, setupAccount, submitRequest } from "@/app/(site)/actions";
import { HONEYPOT_FIELD } from "@/lib/validation/public";
import { Alert, Button, Field, FormMessage, ariaFor, inputClass } from "@/components/ui";

/** Hidden from people (and screen readers); simple bots fill it in. */
function Honeypot() {
  return (
    <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
      <label>
        Leave this empty
        <input type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" defaultValue="" />
      </label>
    </div>
  );
}

function useForm(action: (prev: FormState, fd: FormData) => Promise<FormState>) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, undefined);
  const v = (state?.values ?? {}) as Record<string, string>;
  const err = (k: string) => state?.fieldErrors?.[k]?.[0];
  return { state, formAction, pending, v, err };
}

export function ContactForm() {
  const { state, formAction, pending, v, err } = useForm(sendContactMessage);
  if (state?.ok) return <Alert tone="success" title="Message sent">{state.message}</Alert>;
  return (
    <form action={formAction} className="relative space-y-4" noValidate>
      <Honeypot />
      <FormMessage state={state} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Your name" htmlFor="name" required error={err("name")}>
          <input id="name" name="name" autoComplete="name" maxLength={200} defaultValue={v.name} className={inputClass} {...ariaFor(err("name"), "name")} />
        </Field>
        <Field label="Email" htmlFor="email" required error={err("email")}>
          <input id="email" name="email" type="email" autoComplete="email" maxLength={254} defaultValue={v.email} className={inputClass} {...ariaFor(err("email"), "email")} />
        </Field>
        <Field label="Phone / WhatsApp" htmlFor="phone" error={err("phone")}>
          <input id="phone" name="phone" type="tel" autoComplete="tel" maxLength={40} defaultValue={v.phone} className={inputClass} {...ariaFor(err("phone"), "phone")} />
        </Field>
        <Field label="School" htmlFor="schoolName" error={err("schoolName")}>
          <input id="schoolName" name="schoolName" autoComplete="organization" maxLength={200} defaultValue={v.schoolName} className={inputClass} />
        </Field>
      </div>
      <Field label="Message" htmlFor="message" required error={err("message")}>
        <textarea id="message" name="message" rows={5} maxLength={4000} defaultValue={v.message} className={inputClass} {...ariaFor(err("message"), "message")} />
      </Field>
      <Button type="submit" disabled={pending}>
        {pending ? "Sending…" : "Send message"}
      </Button>
    </form>
  );
}

export type PlanOption = { id: number; label: string };

export function RequestForm({ plans, selectedPlanId }: { plans: PlanOption[]; selectedPlanId: number | null }) {
  const { state, formAction, pending, v, err } = useForm(submitRequest);
  if (state?.ok) return <Alert tone="success" title="Request received">{state.message}</Alert>;
  return (
    <form action={formAction} className="relative space-y-6" noValidate>
      <Honeypot />
      <FormMessage state={state} />

      <Field label="Plan" htmlFor="planId" required error={err("planId")}>
        <select id="planId" name="planId" defaultValue={v.planId ?? (selectedPlanId ? String(selectedPlanId) : "")} className={inputClass} {...ariaFor(err("planId"), "planId")}>
          {!selectedPlanId && <option value="">Choose a plan…</option>}
          {plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </Field>

      <fieldset className="space-y-4">
        <legend className="mb-1 text-sm font-semibold text-zinc-950">School</legend>
        <Field label="School name" htmlFor="schoolName" required error={err("schoolName")}>
          <input id="schoolName" name="schoolName" autoComplete="organization" maxLength={200} defaultValue={v.schoolName} className={inputClass} {...ariaFor(err("schoolName"), "schoolName")} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="City" htmlFor="city" error={err("city")}>
            <input id="city" name="city" autoComplete="address-level2" maxLength={100} defaultValue={v.city} className={inputClass} />
          </Field>
          <Field label="Approximate number of students" htmlFor="expectedStudents" error={err("expectedStudents")}>
            <input id="expectedStudents" name="expectedStudents" inputMode="numeric" maxLength={9} defaultValue={v.expectedStudents} className={inputClass} {...ariaFor(err("expectedStudents"), "expectedStudents")} />
          </Field>
        </div>
      </fieldset>

      <fieldset className="space-y-4">
        <legend className="mb-1 text-sm font-semibold text-zinc-950">Contact person</legend>
        <Field label="Full name" htmlFor="contactName" required error={err("contactName")}>
          <input id="contactName" name="contactName" autoComplete="name" maxLength={200} defaultValue={v.contactName} className={inputClass} {...ariaFor(err("contactName"), "contactName")} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Email" htmlFor="email" required error={err("email")} hint="We send updates about your request here.">
            <input id="email" name="email" type="email" autoComplete="email" maxLength={254} defaultValue={v.email} className={inputClass} {...ariaFor(err("email"), "email")} />
          </Field>
          <Field label="Phone / WhatsApp" htmlFor="phone" required error={err("phone")}>
            <input id="phone" name="phone" type="tel" autoComplete="tel" maxLength={40} defaultValue={v.phone} className={inputClass} {...ariaFor(err("phone"), "phone")} />
          </Field>
        </div>
      </fieldset>

      <Field label="Anything else we should know?" htmlFor="message" error={err("message")}>
        <textarea id="message" name="message" rows={3} maxLength={2000} defaultValue={v.message} className={inputClass} />
      </Field>

      <div className="space-y-3 border-t border-zinc-200 pt-6">
        <p className="text-sm text-zinc-600">Sending this request does not activate a subscription or charge you. We review it first and contact you.</p>
        <Button type="submit" size="lg" disabled={pending}>
          {pending ? "Sending…" : "Send request"}
        </Button>
      </div>
    </form>
  );
}

/** New school's admin chooses their password (from the private status link). */
export function SetupForm({ token, email }: { token: string; email: string }) {
  const { state, formAction, pending, err } = useForm(setupAccount);
  return (
    <form action={formAction} className="space-y-4" noValidate>
      <input type="hidden" name="token" value={token} />
      <FormMessage state={state} />
      <Field label="Sign-in email" htmlFor="setup-email">
        <input id="setup-email" value={email} readOnly autoComplete="username" className={`${inputClass} bg-zinc-50 text-zinc-600`} />
      </Field>
      <Field label="New password" htmlFor="password" required error={err("password")} hint="At least 10 characters.">
        <input id="password" name="password" type="password" autoComplete="new-password" required minLength={10} maxLength={200} className={inputClass} {...ariaFor(err("password"), "password")} />
      </Field>
      <Field label="Repeat the password" htmlFor="confirm" required error={err("confirm")}>
        <input id="confirm" name="confirm" type="password" autoComplete="new-password" required className={inputClass} {...ariaFor(err("confirm"), "confirm")} />
      </Field>
      <Button type="submit" size="lg" className="w-full" disabled={pending}>
        {pending ? "Saving…" : "Save password and sign in"}
      </Button>
    </form>
  );
}
