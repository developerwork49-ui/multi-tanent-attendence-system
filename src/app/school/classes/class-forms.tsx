"use client";

import { useActionState, useState } from "react";
import { saveClass } from "./actions";
import type { FormState } from "@/lib/form";
import { Button, FormMessage, inputBase, inputClass } from "@/components/ui";

/** Add a class (e.g. "Grade 5") or a section of it (e.g. "Grade 5" + "A"). */
export function AddClassForm({ grades }: { grades: string[] }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveClass, undefined);
  const err = (k: string) => state?.fieldErrors?.[k]?.[0];
  // Clear the inputs after each successful add by remounting them.
  const [round, setRound] = useState(0);
  const [handled, setHandled] = useState(state);
  if (state !== handled) {
    setHandled(state);
    if (state?.ok) setRound((r) => r + 1);
  }
  return (
    <form action={action} className="space-y-3">
      <FormMessage state={state} />
      <div key={round} className="flex flex-wrap items-end gap-3">
        <label className="min-w-44 flex-1 text-sm font-medium text-zinc-900">
          Class
          <input name="grade" list="grade-list" maxLength={100} placeholder='e.g. "Grade 5"' className={inputClass} aria-invalid={!!err("grade")} />
          <datalist id="grade-list">
            {grades.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
        </label>
        <label className="w-40 text-sm font-medium text-zinc-900">
          Section <span className="font-normal text-zinc-500">(optional)</span>
          <input name="section" maxLength={50} placeholder='e.g. "A"' className={inputClass} aria-invalid={!!err("section")} />
        </label>
        <label className="w-24 text-sm font-medium text-zinc-900">
          Order
          <input name="sortOrder" inputMode="numeric" placeholder="0" className={inputClass} />
        </label>
        <Button type="submit" disabled={pending}>
          {pending ? "Adding…" : "Add"}
        </Button>
      </div>
      <p className="text-xs text-zinc-500">To add a section to an existing class, type the same class name and a new section. Lower order numbers are listed first.</p>
    </form>
  );
}

export function EditClassRow({ id, grade, section, sortOrder }: { id: number; grade: string; section: string | null; sortOrder: number }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveClass, undefined);
  const [open, setOpen] = useState(false);
  const [handled, setHandled] = useState(state);
  if (state !== handled) {
    setHandled(state);
    if (state?.ok) setOpen(false);
  }
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="text-sm font-medium text-zinc-600 transition-colors hover:text-zinc-950">
        Edit
      </button>
    );
  }
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="classId" value={id} />
      <input name="grade" defaultValue={grade} maxLength={100} aria-label="Class" className={`${inputBase} w-36`} />
      <input name="section" defaultValue={section ?? ""} maxLength={50} aria-label="Section" placeholder="Section" className={`${inputBase} w-20`} />
      <input name="sortOrder" defaultValue={sortOrder} inputMode="numeric" aria-label="Order" className={`${inputBase} w-16`} />
      <Button type="submit" disabled={pending}>Save</Button>
      <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
      {state?.error && <span className="w-full text-xs text-red-600">{state.error}</span>}
    </form>
  );
}
