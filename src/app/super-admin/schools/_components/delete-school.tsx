"use client";

import { useActionState, useState } from "react";
import type { FormState } from "@/lib/form";
import { Button, inputBase } from "@/components/ui";
import { deleteSchool } from "../actions";

type Counts = { students: number; attendance: number; classes: number; logins: number; subscriptions: number; payments: number };

/** Danger zone: permanent deletion, confirmed by typing the school's exact name. */
export function DeleteSchool({ schoolId, name, counts }: { schoolId: number; name: string; counts: Counts }) {
  const [state, action, pending] = useActionState<FormState, FormData>(deleteSchool, undefined);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const n = (v: number, one: string, many: string) => `${v.toLocaleString("en-US")} ${v === 1 ? one : many}`;
  const matches = typed.trim() === name.trim();

  return (
    <section className="rounded-lg border border-red-200 bg-white" aria-labelledby="danger-zone">
      <div className="border-b border-red-200 px-5 py-3">
        <h2 id="danger-zone" className="text-sm font-semibold text-red-700">
          Danger zone
        </h2>
      </div>
      <div className="space-y-4 p-5 text-sm">
        <div>
          <p className="font-medium text-zinc-950">Permanently delete this school</p>
          <p className="mt-1 text-zinc-600">
            Deletes the school and everything that belongs to it: {n(counts.students, "student", "students")},{" "}
            {n(counts.attendance, "attendance record", "attendance records")}, {n(counts.classes, "class", "classes")},{" "}
            {n(counts.logins, "login", "logins")} (School Admins and counters), {n(counts.subscriptions, "subscription", "subscriptions")},{" "}
            {n(counts.payments, "payment", "payments")}, photos, counter data, requests and messages. <strong className="text-zinc-950">This cannot be undone.</strong>{" "}
            To keep the data, make the school inactive instead. The platform activity log keeps a record of the deletion.
          </p>
        </div>
        {!open ? (
          <Button type="button" variant="dangerOutline" onClick={() => setOpen(true)}>
            Permanently delete school…
          </Button>
        ) : (
          <form action={action} className="space-y-3">
            <input type="hidden" name="schoolId" value={schoolId} />
            <div>
              <label htmlFor="confirmName" className="block text-zinc-700">
                Type the school&apos;s name <strong className="select-all font-semibold text-zinc-950">{name}</strong> to confirm:
              </label>
              <input
                id="confirmName"
                name="confirmName"
                autoComplete="off"
                autoFocus
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                className={`${inputBase} mt-1.5 block w-full max-w-md`}
                aria-describedby={state?.error ? "delete-error" : undefined}
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="danger" disabled={!matches || pending}>
                {pending ? "Deleting…" : "Delete permanently"}
              </Button>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setOpen(false);
                  setTyped("");
                }}
                disabled={pending}
              >
                Cancel
              </Button>
            </div>
            {state?.error && (
              <p id="delete-error" className="text-red-600" role="alert">
                {state.error}
              </p>
            )}
          </form>
        )}
      </div>
    </section>
  );
}
