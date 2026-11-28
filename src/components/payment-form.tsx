"use client";

import { useActionState } from "react";
import type { FormState } from "@/lib/form";
import { Alert, Button, Field, FormMessage, ariaFor, inputClass } from "@/components/ui";

const METHODS: [string, string][] = [
  ["BANK_TRANSFER", "Bank transfer"],
  ["ONLINE", "Online / mobile wallet (e.g. JazzCash, Easypaisa)"],
  ["CHEQUE", "Cheque"],
  ["CASH", "Cash"],
  ["OTHER", "Other"],
];

/**
 * "I have paid" form: amount, method, transaction reference, date and an
 * optional receipt (photo or PDF). Used on the public request status page
 * and in the School Admin portal for plan changes.
 */
export function PaymentForm({
  action,
  hidden,
  amount,
  currency,
  today,
}: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  hidden: Record<string, string>;
  /** Amount due, pre-filled (e.g. "12000.00"). */
  amount: string;
  currency: string;
  /** YYYY-MM-DD, the latest allowed payment date. */
  today: string;
}) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(action, undefined);
  const v = (state?.values ?? {}) as Record<string, string>;
  const err = (k: string) => state?.fieldErrors?.[k]?.[0];
  if (state?.ok) return <Alert tone="success" title="Payment details sent">{state.message}</Alert>;

  return (
    <form action={formAction} className="space-y-4" noValidate>
      {Object.entries(hidden).map(([k, val]) => (
        <input key={k} type="hidden" name={k} value={val} />
      ))}
      <FormMessage state={state} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={`Amount paid (${currency})`} htmlFor="pay-amount" required error={err("amount")}>
          <input id="pay-amount" name="amount" inputMode="decimal" defaultValue={v.amount ?? amount} className={inputClass} {...ariaFor(err("amount"), "pay-amount")} />
        </Field>
        <Field label="Date paid" htmlFor="pay-paidOn" required error={err("paidOn")}>
          <input id="pay-paidOn" name="paidOn" type="date" max={today} defaultValue={v.paidOn ?? today} className={inputClass} {...ariaFor(err("paidOn"), "pay-paidOn")} />
        </Field>
        <Field label="How did you pay?" htmlFor="pay-method" required error={err("method")}>
          <select id="pay-method" name="method" defaultValue={v.method ?? "BANK_TRANSFER"} className={inputClass}>
            {METHODS.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Transaction reference" htmlFor="pay-reference" required error={err("reference")} hint="From your bank or wallet receipt.">
          <input id="pay-reference" name="reference" maxLength={200} defaultValue={v.reference} className={inputClass} {...ariaFor(err("reference"), "pay-reference")} />
        </Field>
        <Field label="Paid by (name on the account)" htmlFor="pay-payerName" error={err("payerName")}>
          <input id="pay-payerName" name="payerName" maxLength={200} defaultValue={v.payerName} className={inputClass} />
        </Field>
        <Field label="Receipt or screenshot" htmlFor="pay-proof" error={err("proof")} hint="Optional but recommended. JPG, PNG, WebP or PDF, up to 2 MB.">
          <input
            id="pay-proof"
            name="proof"
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            className="mt-1.5 block w-full text-sm text-zinc-600 file:mr-3 file:rounded-md file:border-0 file:bg-zinc-100 file:px-3 file:py-2 file:text-sm file:font-medium file:text-zinc-900 hover:file:bg-zinc-200"
          />
        </Field>
      </div>
      <Field label="Note" htmlFor="pay-note" error={err("note")}>
        <textarea id="pay-note" name="note" rows={2} maxLength={1000} defaultValue={v.note} className={inputClass} />
      </Field>
      <Button type="submit" disabled={pending}>
        {pending ? "Sending…" : "Send payment details"}
      </Button>
      <p className="text-xs text-zinc-500">We verify every payment by hand. You will see the result here.</p>
    </form>
  );
}
