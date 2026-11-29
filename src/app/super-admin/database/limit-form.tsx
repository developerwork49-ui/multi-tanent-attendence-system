"use client";

import { useActionState } from "react";
import type { FormState } from "@/lib/form";
import { Button, FormMessage, inputBase } from "@/components/ui";
import { saveDbLimit } from "./actions";

export function DbLimitForm({ limitMb }: { limitMb: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveDbLimit, undefined);
  return (
    <form action={action} className="space-y-3">
      <FormMessage state={state} />
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="limitMb" className="block text-sm font-medium text-zinc-900">
            Database plan limit (MB)
          </label>
          <input
            id="limitMb"
            name="limitMb"
            inputMode="decimal"
            defaultValue={String(state?.values?.limitMb ?? limitMb)}
            placeholder="e.g. 512"
            className={`${inputBase} mt-1.5 w-40 tabular-nums`}
          />
        </div>
        <Button type="submit" variant="secondary" disabled={pending}>
          {pending ? "Saving…" : "Save limit"}
        </Button>
      </div>
      <p className="text-xs text-zinc-500">The storage included in your database hosting plan (see your provider&apos;s dashboard). Leave empty if unknown.</p>
    </form>
  );
}
