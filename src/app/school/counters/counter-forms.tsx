"use client";

import { useActionState, useState } from "react";
import type { FormState } from "@/lib/form";
import { Button, Field, FormMessage, ariaFor, inputBase, inputClass } from "@/components/ui";
import { addCounter, resetCounterPassword } from "./actions";

export function AddCounterForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(addCounter, undefined);
  const err = (k: string) => state?.fieldErrors?.[k]?.[0];
  const v = (state?.ok ? {} : (state?.values ?? {})) as Record<string, string>;
  return (
    <form action={action} key={state?.ok ? String(state.message) : "form"} className="space-y-4" noValidate>
      <FormMessage state={state} />
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Name" htmlFor="c-name" required error={err("fullName")} hint="e.g. Main gate counter">
          <input id="c-name" name="fullName" maxLength={200} defaultValue={v.fullName} className={inputClass} {...ariaFor(err("fullName"), "c-name")} />
        </Field>
        <Field label="Login ID (email format)" htmlFor="c-email" required error={err("email")} hint="Doesn't need to be a real mailbox.">
          <input id="c-email" name="email" type="email" autoComplete="off" maxLength={254} defaultValue={v.email} className={inputClass} {...ariaFor(err("email"), "c-email")} />
        </Field>
        <Field label="Password" htmlFor="c-password" required error={err("password")} hint="At least 10 characters.">
          <input id="c-password" name="password" type="password" autoComplete="new-password" maxLength={200} className={inputClass} {...ariaFor(err("password"), "c-password")} />
        </Field>
      </div>
      <Button type="submit" disabled={pending}>
        {pending ? "Creating…" : "Create counter login"}
      </Button>
    </form>
  );
}

export function ResetCounterPassword({ userId }: { userId: number }) {
  const [state, action, pending] = useActionState<FormState, FormData>(resetCounterPassword, undefined);
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <span className="inline-flex items-center gap-2">
        <button type="button" onClick={() => setOpen(true)} className="text-sm font-medium text-zinc-600 hover:text-zinc-950">
          New password
        </button>
        {state?.message && <span className="text-xs text-emerald-700">{state.message}</span>}
      </span>
    );
  }
  return (
    <form action={action} className="flex flex-wrap items-center gap-2" onSubmit={() => setTimeout(() => setOpen(false), 0)}>
      <input type="hidden" name="userId" value={userId} />
      <input name="password" type="password" autoComplete="new-password" placeholder="New password" aria-label="New password" className={`${inputBase} w-44`} />
      <Button type="submit" disabled={pending}>
        Save
      </Button>
      <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
        Cancel
      </Button>
      {state?.error && <span className="w-full text-xs text-red-600">{state.error}</span>}
    </form>
  );
}
