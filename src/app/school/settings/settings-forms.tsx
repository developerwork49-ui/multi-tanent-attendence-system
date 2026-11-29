"use client";

import { useActionState } from "react";
import type { FormState } from "@/lib/form";
import { Button, Card, CardHeader, Field, FormMessage, ariaFor, checkClass, inputClass } from "@/components/ui";
import { WEEKDAY_NAMES } from "@/lib/attendance-window";
import { saveProfile, saveSchedule } from "./actions";

function useForm(action: (p: FormState, f: FormData) => Promise<FormState>) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, undefined);
  const err = (k: string) => state?.fieldErrors?.[k]?.[0];
  return { state, formAction, pending, err };
}

export function ProfileForm({ initial }: { initial: Record<"principalName" | "phone" | "email" | "address" | "website", string> }) {
  const { state, formAction, pending, err } = useForm(saveProfile);
  const v = { ...initial, ...((state?.values as Record<string, string>) ?? {}) };
  const input = (name: keyof typeof initial, label: string, max: number, type = "text") => (
    <Field label={label} htmlFor={name} error={err(name)}>
      <input id={name} name={name} type={type} maxLength={max} defaultValue={v[name]} className={inputClass} {...ariaFor(err(name), name)} />
    </Field>
  );
  return (
    <Card>
      <CardHeader title="School profile" description="Shown to your staff and printed on reports." />
      <form action={formAction} className="space-y-4 p-5" noValidate>
        <FormMessage state={state} />
        <div className="grid gap-4 sm:grid-cols-2">
          {input("principalName", "Principal", 200)}
          {input("phone", "Office phone", 40, "tel")}
          {input("email", "Office email", 254, "email")}
          {input("website", "Website", 200)}
          <div className="sm:col-span-2">{input("address", "Address", 500)}</div>
        </div>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save profile"}
        </Button>
      </form>
    </Card>
  );
}

export function ScheduleForm({ initial }: { initial: { start: string; end: string; grace: string; days: number } }) {
  const { state, formAction, pending, err } = useForm(saveSchedule);
  return (
    <Card>
      <CardHeader title="Attendance schedule" description="When students can be marked present at the counter." />
      <form action={formAction} className="space-y-5 p-5" noValidate>
        <FormMessage state={state} />
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Start time" htmlFor="start" error={err("start")} hint="Scanning opens.">
            <input id="start" name="start" type="time" defaultValue={initial.start} className={inputClass} {...ariaFor(err("start"), "start")} />
          </Field>
          <Field label="End time" htmlFor="end" error={err("end")} hint="On-time arrivals until here.">
            <input id="end" name="end" type="time" defaultValue={initial.end} className={inputClass} {...ariaFor(err("end"), "end")} />
          </Field>
          <Field label="Grace period (minutes)" htmlFor="grace" error={err("grace")} hint="Late arrivals still count as present.">
            <input id="grace" name="grace" inputMode="numeric" defaultValue={initial.grace} className={inputClass} {...ariaFor(err("grace"), "grace")} />
          </Field>
        </div>
        <fieldset>
          <legend className="text-sm font-medium text-zinc-900">School days</legend>
          <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
            {WEEKDAY_NAMES.map((d, i) => (
              <label key={d} className="flex items-center gap-2 text-sm text-zinc-700">
                <input type="checkbox" name="days" value={i} defaultChecked={(initial.days & (1 << i)) !== 0} className={checkClass} />
                {d}
              </label>
            ))}
          </div>
          {err("days") && <p className="mt-1.5 text-xs text-red-600">{err("days")}</p>}
        </fieldset>
        <p className="text-xs text-zinc-500">
          Leave both times empty to allow scanning all day. After the grace period ends, scanning closes for the day. Students without a mark are then
          marked absent automatically, as soon as every counter computer has sent its scans (you can also close the day yourself in the register).
        </p>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save schedule"}
        </Button>
      </form>
    </Card>
  );
}
