"use client";

import { useActionState, useState } from "react";
import { Button, inputBase } from "@/components/ui";
import { createDemo, removeDemo, type DemoState } from "./actions";

export function CreateDemoForm({ choices }: { choices: readonly number[] }) {
  const [state, action, pending] = useActionState<DemoState, FormData>(createDemo, undefined);
  return (
    <div className="space-y-4">
      <form action={action} className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="students" className="block text-sm font-medium text-zinc-900">
            Students
          </label>
          <select id="students" name="students" defaultValue="120" className={`${inputBase} mt-1.5 w-32`}>
            {choices.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? "Creating…" : "Create demo school"}
        </Button>
      </form>
      {state?.error && <p className="text-sm text-red-600">{state.error}</p>}
      {state?.logins && (
        <div className="rounded-md border border-zinc-300 bg-zinc-50 p-4 text-sm" role="status">
          <p className="font-medium text-zinc-950">{state.message} Save these logins now: the passwords are not shown again.</p>
          <dl className="mt-3 grid gap-x-6 gap-y-1 font-mono text-[13px] sm:grid-cols-[auto_1fr]">
            <dt className="text-zinc-500">School Admin</dt>
            <dd className="text-zinc-950">
              {state.logins.admin.email} · {state.logins.admin.password}
            </dd>
            <dt className="text-zinc-500">Counter</dt>
            <dd className="text-zinc-950">
              {state.logins.counter.email} · {state.logins.counter.password}
            </dd>
          </dl>
        </div>
      )}
    </div>
  );
}

export function RemoveDemoButton({ disabled }: { disabled: boolean }) {
  const [state, action, pending] = useActionState<DemoState, FormData>(removeDemo, undefined);
  const [asking, setAsking] = useState(false);
  return (
    <form action={action} className="flex flex-wrap items-center gap-3" onSubmit={() => setTimeout(() => setAsking(false), 0)}>
      {!asking ? (
        <Button type="button" variant="dangerOutline" disabled={disabled} onClick={() => setAsking(true)}>
          Remove all demo data
        </Button>
      ) : (
        <>
          <span className="text-sm text-zinc-700">Delete every demo school with its students, attendance and logins?</span>
          <Button type="submit" variant="danger" disabled={pending}>
            {pending ? "Removing…" : "Yes, remove"}
          </Button>
          <Button type="button" variant="secondary" onClick={() => setAsking(false)}>
            Cancel
          </Button>
        </>
      )}
      {state?.message && <span className="text-sm text-emerald-700">{state.message}</span>}
      {state?.error && <span className="text-sm text-red-600">{state.error}</span>}
    </form>
  );
}
