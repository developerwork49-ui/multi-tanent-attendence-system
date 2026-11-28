"use client";

import { useActionState, useState } from "react";
import type { FormState } from "@/lib/form";
import { Alert, Button, Field, FormMessage, ariaFor, checkClass, inputClass } from "@/components/ui";
import { activateRequest, approveRequest, rejectPayment, rejectRequest } from "../actions";

export type PlanChoice = {
  id: number;
  name: string;
  price: string;
  priceInput: string;
  storage: string;
  students: string;
  /** Warning when the school's current usage is above this plan's limits (upgrades). */
  warning: string | null;
};

const METHODS: [string, string][] = [
  ["BANK_TRANSFER", "Bank transfer"],
  ["ONLINE", "Online / mobile wallet"],
  ["CASH", "Cash"],
  ["CHEQUE", "Cheque"],
  ["OTHER", "Other"],
];

function useForm(action: (prev: FormState, fd: FormData) => Promise<FormState>) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, undefined);
  const v = (state?.values ?? {}) as Record<string, string>;
  const err = (k: string) => state?.fieldErrors?.[k]?.[0];
  return { state, formAction, pending, v, err };
}

/** Approve: choose the plan actually given (may differ from the request) and the amount due. */
export function ApproveForm({ requestId, plans, requestedPlanId }: { requestId: number; plans: PlanChoice[]; requestedPlanId: number }) {
  const { state, formAction, pending, v, err } = useForm(approveRequest);
  const initial = plans.find((p) => p.id === requestedPlanId) ?? plans[0];
  const [planId, setPlanId] = useState<number>(initial?.id ?? 0);
  const [amount, setAmount] = useState<string>(initial?.priceInput ?? "");
  const plan = plans.find((p) => p.id === planId) ?? null;
  if (state?.ok) return <Alert tone="success">{state.message}</Alert>;
  if (plans.length === 0) return <Alert tone="warning">There are no available plans. Create or re-activate a plan first.</Alert>;

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <input type="hidden" name="requestId" value={requestId} />
      <FormMessage state={state} />
      <Field label="Plan to give this school" htmlFor="planId" required error={err("planId")}>
        <select
          id="planId"
          name="planId"
          value={planId}
          onChange={(e) => {
            const next = plans.find((p) => p.id === Number(e.target.value));
            setPlanId(Number(e.target.value));
            if (next) setAmount(next.priceInput);
          }}
          className={inputClass}
        >
          {plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.id === requestedPlanId ? " (requested)" : ""}
            </option>
          ))}
        </select>
      </Field>
      {plan && (
        <div className="rounded-md border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm">
          <p className="font-medium text-zinc-950">{plan.name}</p>
          <p className="mt-0.5 text-zinc-600">
            {plan.price} · {plan.storage} · {plan.students}
          </p>
          {plan.id !== requestedPlanId && <p className="mt-1.5 text-amber-800">This is a different plan from the one the customer requested.</p>}
          {plan.warning && <p className="mt-1.5 text-red-700">{plan.warning}</p>}
        </div>
      )}
      <Field label="Amount due" htmlFor="amount" required error={err("amount")} hint="Normally the plan price. Enter 0 if nothing needs to be paid.">
        <input id="amount" name="amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} className={inputClass} {...ariaFor(err("amount"), "amount")} />
      </Field>
      <Field label="Note for the customer" htmlFor="note" error={err("note")}>
        <textarea id="note" name="note" rows={2} maxLength={1000} defaultValue={v.note} className={inputClass} />
      </Field>
      <Button type="submit" disabled={pending}>
        {pending ? "Approving…" : "Approve request"}
      </Button>
    </form>
  );
}

/** Reject a request or a payment, with a reason the customer will see. */
export function RejectForm({ kind, id }: { kind: "request" | "payment"; id: number }) {
  const { state, formAction, pending, v, err } = useForm(kind === "request" ? rejectRequest : rejectPayment);
  const [open, setOpen] = useState(false);
  if (state?.ok) return <Alert tone="success">{state.message}</Alert>;
  if (!open) {
    return (
      <Button type="button" variant="dangerOutline" onClick={() => setOpen(true)}>
        {kind === "request" ? "Reject request…" : "Reject this payment…"}
      </Button>
    );
  }
  return (
    <form action={formAction} className="space-y-3" noValidate>
      <input type="hidden" name={kind === "request" ? "requestId" : "submissionId"} value={id} />
      <FormMessage state={state} />
      <Field label="Reason (the customer sees this)" htmlFor={`reason-${kind}`} required error={err("reason")}>
        <textarea id={`reason-${kind}`} name="reason" rows={3} maxLength={1000} defaultValue={v.reason} className={inputClass} {...ariaFor(err("reason"), `reason-${kind}`)} />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" variant="danger" disabled={pending}>
          {pending ? "Rejecting…" : kind === "request" ? "Reject request" : "Reject payment"}
        </Button>
        <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export type ActivationDefaults = { slug: string; timezone: string; adminName: string; adminEmail: string };

/**
 * Verify the payment and activate. For a new school this also asks for its
 * web name, time zone and first admin login.
 */
export function ActivateForm({
  requestId,
  mode,
  submissionId,
  newSchool,
  defaults,
  timeZones,
  amountDue,
  customQuota,
}: {
  requestId: number;
  mode: "submission" | "manual" | "free";
  submissionId?: number;
  newSchool: boolean;
  defaults: ActivationDefaults;
  timeZones: { value: string; label: string }[];
  amountDue: string;
  /** Upgrades: the school's custom storage quota (it would hide the new plan's limit). */
  customQuota: string | null;
}) {
  const { state, formAction, pending, v, err } = useForm(activateRequest);
  const val = (k: keyof ActivationDefaults) => v[k] ?? defaults[k];
  if (state?.ok) return <Alert tone="success">{state.message}</Alert>;
  const label = mode === "submission" ? "Verify payment and activate" : mode === "manual" ? "Record payment and activate" : "Activate";

  return (
    <form action={formAction} className="space-y-4" noValidate>
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="mode" value={mode} />
      {submissionId && <input type="hidden" name="submissionId" value={submissionId} />}
      <FormMessage state={state} />

      {mode === "manual" && (
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-medium text-zinc-950">Payment received</legend>
          <Field label="Amount" htmlFor="m-amount" required error={err("amount")}>
            <input id="m-amount" name="amount" inputMode="decimal" defaultValue={v.amount ?? amountDue} className={inputClass} {...ariaFor(err("amount"), "m-amount")} />
          </Field>
          <Field label="Method" htmlFor="m-method" required error={err("method")}>
            <select id="m-method" name="method" defaultValue={v.method ?? "CASH"} className={inputClass}>
              {METHODS.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Reference / receipt no." htmlFor="m-reference" required error={err("reference")}>
            <input id="m-reference" name="reference" maxLength={200} defaultValue={v.reference} className={inputClass} {...ariaFor(err("reference"), "m-reference")} />
          </Field>
          <Field label="Paid on" htmlFor="m-paidOn" required error={err("paidOn")}>
            <input id="m-paidOn" name="paidOn" type="date" defaultValue={v.paidOn} className={inputClass} {...ariaFor(err("paidOn"), "m-paidOn")} />
          </Field>
        </fieldset>
      )}

      {newSchool && (
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-medium text-zinc-950">New school</legend>
          <Field label="Web name" htmlFor="slug" required error={err("slug")} hint="Lowercase letters, numbers, hyphens.">
            <input id="slug" name="slug" maxLength={80} defaultValue={val("slug")} className={inputClass} {...ariaFor(err("slug"), "slug")} />
          </Field>
          <Field label="Time zone" htmlFor="timezone" required error={err("timezone")}>
            <select id="timezone" name="timezone" defaultValue={val("timezone")} className={inputClass}>
              {timeZones.map((z) => (
                <option key={z.value} value={z.value}>
                  {z.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="School Admin name" htmlFor="adminName" required error={err("adminName")}>
            <input id="adminName" name="adminName" maxLength={200} defaultValue={val("adminName")} className={inputClass} {...ariaFor(err("adminName"), "adminName")} />
          </Field>
          <Field label="School Admin email (sign-in)" htmlFor="adminEmail" required error={err("adminEmail")}>
            <input id="adminEmail" name="adminEmail" type="email" maxLength={254} defaultValue={val("adminEmail")} className={inputClass} {...ariaFor(err("adminEmail"), "adminEmail")} />
          </Field>
          <p className="text-xs text-zinc-500 sm:col-span-2">
            No password is created or sent. The customer chooses their own password through their private status link.
          </p>
        </fieldset>
      )}

      {customQuota && (
        <label className="flex items-start gap-2.5 text-sm text-zinc-700">
          <input type="checkbox" name="removeCustomQuota" defaultChecked className={`${checkClass} mt-0.5`} />
          <span>
            Remove this school&apos;s custom storage quota ({customQuota}) so the new plan&apos;s storage limit applies.
          </span>
        </label>
      )}

      <Button type="submit" variant={mode === "free" ? "primary" : "success"} disabled={pending}>
        {pending ? "Working…" : label}
      </Button>
    </form>
  );
}
