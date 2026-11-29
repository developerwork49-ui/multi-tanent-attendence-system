import { Suspense } from "react";
import { requireCounter } from "@/lib/auth/dal";
import { CounterApp } from "./counter-app";

export default function CounterPage() {
  return (
    <Suspense fallback={<div className="flex flex-1 items-center justify-center text-sm text-zinc-500">Loading…</div>}>
      <Gate />
    </Suspense>
  );
}

/** Only counter logins may open the counter (others are sent to their own home page). */
async function Gate() {
  await requireCounter();
  return <CounterApp />;
}
