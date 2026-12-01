"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import type { FormState } from "@/lib/form";
import { Button, Card, CardHeader, Field, FormMessage, ariaFor, checkClass, inputBase, inputClass } from "@/components/ui";
import { WEEKDAY_NAMES, fmtMinute, from12h, type Period } from "@/lib/attendance-window";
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

export type TimeParts = { hour: string; minute: string; period: Period };
export type ScheduleInitial = { allDay: boolean; start: TimeParts; end: TimeParts; grace: string; days: number };

const HOURS = Array.from({ length: 12 }, (_, i) => String(i + 1));
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, "0"));

/** Minutes since midnight from the three controls, or null while incomplete. */
function toMinute(t: TimeParts): number | null {
  if (!t.hour || t.minute === "") return null;
  return from12h(Number(t.hour), Number(t.minute), t.period);
}

/** "11:00 AM", or "1:00 AM (next day)" past midnight. */
function clock(m: number): string {
  return m >= 1440 ? `${fmtMinute(m - 1440)} (next day)` : fmtMinute(m);
}

export function ScheduleForm({ initial }: { initial: ScheduleInitial }) {
  const { state, formAction, pending, err } = useForm(saveSchedule);
  // Controlled, so the choices stay on screen after saving (and after an error).
  const [allDay, setAllDay] = useState(initial.allDay);
  const [start, setStart] = useState(initial.start);
  const [end, setEnd] = useState(initial.end);
  const [grace, setGrace] = useState(initial.grace);

  const s = toMinute(start);
  const e = toMinute(end);
  const g = /^\d{1,3}$/.test(grace.trim()) ? Number(grace) : null;
  const valid = s !== null && e !== null && e > s && g !== null && g <= 240;
  const lastMinute = valid ? Math.min(1439, e + g) : 0;

  // Submitted by hand (not <form action>) so React does not reset the form after saving.
  function submit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const data = new FormData(ev.currentTarget);
    startTransition(() => formAction(data));
  }

  return (
    <Card>
      <CardHeader title="Attendance schedule" description="When student cards can be scanned. Scans outside these times are refused." />
      <form onSubmit={submit} className="space-y-5 p-5" noValidate>
        <FormMessage state={state} />

        <fieldset>
          <legend className="text-sm font-medium text-zinc-900">Scanning hours</legend>
          <div className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
            <label className="flex items-center gap-2 text-sm text-zinc-700">
              <input type="radio" name="mode" value="window" checked={!allDay} onChange={() => setAllDay(false)} className={checkClass} />
              Set a start and end time
            </label>
            <label className="flex items-center gap-2 text-sm text-zinc-700">
              <input type="radio" name="mode" value="allday" checked={allDay} onChange={() => setAllDay(true)} className={checkClass} />
              All day (no time limit)
            </label>
          </div>
        </fieldset>

        {allDay ? (
          <>
            <input type="hidden" name="grace" value={grace} />
            <p className="rounded-md border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm text-zinc-600">
              Cards can be scanned at any time on school days. Students without a mark are marked absent automatically after midnight.
            </p>
          </>
        ) : (
          <>
            <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-[auto_auto_1fr]">
              <TimePicker name="start" label="Start time" hint="Scanning opens." value={start} onChange={setStart} error={err("start")} />
              <TimePicker name="end" label="End time" hint="On-time arrivals until here." value={end} onChange={setEnd} error={err("end")} />
              <Field label="Grace period" htmlFor="grace" error={err("grace")} hint="Late arrivals still count as present.">
                <div className="mt-1.5 flex items-center gap-2">
                  <input
                    id="grace"
                    name="grace"
                    inputMode="numeric"
                    value={grace}
                    onChange={(ev) => setGrace(ev.target.value)}
                    className={`${inputBase} w-20 tabular-nums`}
                    {...ariaFor(err("grace"), "grace")}
                  />
                  <span className="text-sm text-zinc-600">minutes</span>
                </div>
              </Field>
            </div>

            {valid ? (
              <dl className="divide-y divide-zinc-200 rounded-md border border-zinc-200 text-sm" aria-live="polite">
                <TimelineRow when={`${fmtMinute(s)} – ${fmtMinute(e)}`} what="On time: marked Present." />
                {g > 0 && <TimelineRow when={`${fmtMinute(e)} – ${fmtMinute(lastMinute)}`} what="Late: still marked Present (arrival time is kept)." />}
                <TimelineRow
                  when={`After ${fmtMinute(lastMinute)}`}
                  what="Window closed: every scan is refused. Students without a mark are marked Absent automatically."
                />
                <TimelineRow
                  when={`Until ${clock(lastMinute + 120)}`}
                  what="Offline counter computers can still send scans made in time. After that, absents are marked for everyone anyway."
                />
              </dl>
            ) : (
              <p className="text-xs text-zinc-500">Choose a start and end time (the end must be after the start) to see the day&rsquo;s timeline.</p>
            )}
          </>
        )}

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
          Closing the day is automatic: no button to press. Mistakes can be fixed any time in the attendance register with Edit mode.
        </p>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save schedule"}
        </Button>
      </form>
    </Card>
  );
}

function TimelineRow({ when, what }: { when: string; what: string }) {
  return (
    <div className="grid gap-1 px-4 py-2.5 sm:grid-cols-[11rem_1fr] sm:gap-4">
      <dt className="font-medium tabular-nums text-zinc-950">{when}</dt>
      <dd className="text-zinc-600">{what}</dd>
    </div>
  );
}

/** 12-hour time: hour and minute dropdowns plus an AM/PM toggle. Posts <name>Hour, <name>Minute, <name>Period. */
function TimePicker({
  name,
  label,
  hint,
  value,
  onChange,
  error,
}: {
  name: "start" | "end";
  label: string;
  hint: string;
  value: TimeParts;
  onChange: (t: TimeParts) => void;
  error?: string;
}) {
  const minutes = value.minute && !MINUTES.includes(value.minute) ? [...MINUTES, value.minute].sort() : MINUTES;
  const invalidProps = error ? { "aria-invalid": true as const, "aria-describedby": `${name}-error` } : {};
  return (
    <fieldset>
      <legend className="block text-sm font-medium text-zinc-900">{label}</legend>
      <div className="mt-1.5 flex items-center gap-1.5">
        <select
          id={name}
          name={`${name}Hour`}
          aria-label={`${label}: hour`}
          value={value.hour}
          onChange={(ev) => onChange({ ...value, hour: ev.target.value })}
          className={`${inputBase} w-[4.25rem] tabular-nums`}
          {...invalidProps}
        >
          {HOURS.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>
        <span className="text-zinc-400" aria-hidden>
          :
        </span>
        <select
          name={`${name}Minute`}
          aria-label={`${label}: minutes`}
          value={value.minute}
          onChange={(ev) => onChange({ ...value, minute: ev.target.value })}
          className={`${inputBase} w-[4.25rem] tabular-nums`}
          {...invalidProps}
        >
          {minutes.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <div role="radiogroup" aria-label={`${label}: AM or PM`} className="ml-1 inline-flex rounded-md border border-zinc-300 bg-white p-0.5 shadow-xs">
          {(["AM", "PM"] as const).map((p) => (
            <label
              key={p}
              className="cursor-pointer rounded px-2.5 py-1.5 text-sm font-medium text-zinc-600 transition-colors hover:text-zinc-950 has-[:checked]:bg-zinc-900 has-[:checked]:text-white has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-zinc-900/20"
            >
              <input
                type="radio"
                name={`${name}Period`}
                value={p}
                checked={value.period === p}
                onChange={() => onChange({ ...value, period: p })}
                className="sr-only"
              />
              {p}
            </label>
          ))}
        </div>
      </div>
      {error ? (
        <p id={`${name}-error`} className="mt-1.5 text-xs text-red-600">
          {error}
        </p>
      ) : (
        <p className="mt-1.5 text-xs text-zinc-500">{hint}</p>
      )}
    </fieldset>
  );
}
