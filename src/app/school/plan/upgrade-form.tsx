"use client";

import { useActionState, useState } from "react";
import type { FormState } from "@/lib/form";
import { Alert, Button, Field, FormMessage, inputClass } from "@/components/ui";
import { requestUpgrade } from "./actions";

export type PlanOption = { id: number; name: string; price: string; storage: string; students: string; current: boolean; warning: string | null };

/** Pick another plan and send a plan-change request. */
export function UpgradeForm({ plans }: { plans: PlanOption[] }) {
  const [state, action, pending] = useActionState<FormState, FormData>(requestUpgrade, undefined);
  const [chosen, setChosen] = useState<number | null>(null);
  if (state?.ok) return <Alert tone="success">{state.message}</Alert>;
  const plan = plans.find((p) => p.id === chosen);

  return (
    <form action={action} className="space-y-4" noValidate>
      <FormMessage state={state} />
      <fieldset>
        <legend className="sr-only">Plans</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          {plans.map((p) => (
            <label
              key={p.id}
              className={`flex cursor-pointer flex-col rounded-lg border p-4 text-sm transition-colors ${
                chosen === p.id ? "border-zinc-900 ring-1 ring-zinc-900" : "border-zinc-200 hover:border-zinc-400"
              }`}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-2 font-medium text-zinc-950">
                  <input type="radio" name="planId" value={p.id} checked={chosen === p.id} onChange={() => setChosen(p.id)} />
                  {p.name}
                </span>
                {p.current && <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-600">Current</span>}
              </span>
              <span className="mt-2 tabular-nums text-zinc-950">{p.price}</span>
              <span className="mt-0.5 text-zinc-600">
                {p.storage} · {p.students}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {plan?.warning && <Alert tone="warning">{plan.warning}</Alert>}
      <Field label="Note (optional)" htmlFor="note">
        <textarea id="note" name="note" rows={2} maxLength={1000} className={inputClass} />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || chosen === null}>
          {pending ? "Sending…" : plan?.current ? "Request renewal" : "Request plan change"}
        </Button>
        <span className="text-xs text-zinc-500">Nothing changes until the request is approved and paid. The new plan then starts that day. Your data is never deleted.</span>
      </div>
    </form>
  );
}
