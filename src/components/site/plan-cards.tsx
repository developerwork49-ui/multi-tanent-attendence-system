import { ButtonLink } from "@/components/ui";
import { formatPrice, periodWord, storageLabel, studentLimitLabel, type PublicPlan } from "@/lib/plans";

export const NO_PLANS_MESSAGE = "No plans are currently available. Please check back later.";

function Check() {
  return (
    <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden className="mt-0.5 shrink-0 text-zinc-900">
      <path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Pricing cards for the active plans (or a clear message when there are none). */
export function PlanCards({ plans }: { plans: PublicPlan[] }) {
  if (plans.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-zinc-300 px-6 py-14 text-center">
        <p className="text-sm text-zinc-600">{NO_PLANS_MESSAGE}</p>
      </div>
    );
  }
  const cols = plans.length === 1 ? "mx-auto max-w-sm" : plans.length === 2 ? "mx-auto max-w-3xl sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-3";
  return (
    <ul className={`grid gap-6 ${cols}`}>
      {plans.map((p) => (
        <li key={p.id} className="flex flex-col rounded-lg border border-zinc-200 bg-white p-6">
          <h3 className="text-base font-semibold text-zinc-950">{p.name}</h3>
          {p.description && <p className="mt-1 text-sm text-zinc-500">{p.description}</p>}
          <p className="mt-5 flex items-baseline gap-1.5">
            <span className="text-3xl font-semibold tracking-tight text-zinc-950 tabular-nums">{formatPrice(p.priceMinor, p.currency)}</span>
            <span className="text-sm text-zinc-500">/ {periodWord(p.billingPeriod)}</span>
          </p>
          <ul className="mt-6 flex-1 space-y-2.5 border-t border-zinc-100 pt-6 text-sm text-zinc-700">
            <li className="flex gap-2.5">
              <Check />
              <span>{storageLabel(p.storageLimitBytes)}</span>
            </li>
            <li className="flex gap-2.5">
              <Check />
              <span>{studentLimitLabel(p.studentLimit)}</span>
            </li>
            {p.features.map((f, i) => (
              <li key={i} className="flex gap-2.5">
                <Check />
                <span>{f}</span>
              </li>
            ))}
          </ul>
          <ButtonLink href={`/request?plan=${p.id}`} className="mt-8 w-full">
            Request this plan
          </ButtonLink>
        </li>
      ))}
    </ul>
  );
}
