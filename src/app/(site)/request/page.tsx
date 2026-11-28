import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { toId } from "@/lib/form";
import { formatPrice, listPublicPlans, periodWord, storageLabel, studentLimitLabel, type PublicPlan } from "@/lib/plans";
import { Alert } from "@/components/ui";
import { container } from "@/components/site/site-chrome";
import { NO_PLANS_MESSAGE } from "@/components/site/plan-cards";
import { RequestForm } from "@/components/site/forms";

export const metadata: Metadata = {
  title: "Request access",
  description: "Send a registration request for your school. Nothing is charged until your request is approved.",
};

export default function RequestPage({ searchParams }: PageProps<"/request">) {
  return (
    <section>
      <div className={`${container} py-14 sm:py-16`}>
        <p className="text-sm text-zinc-500">
          <Link href="/pricing" className="transition-colors hover:text-zinc-950">
            Pricing
          </Link>{" "}
          <span className="text-zinc-300">/</span> Request access
        </p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight text-zinc-950 sm:text-4xl">Request access for your school</h1>
        <p className="mt-3 max-w-2xl text-zinc-600">Tell us about your school. We review every request and contact you before anything is charged.</p>
        <Suspense fallback={<div className="mt-10 h-96 animate-pulse rounded-lg bg-zinc-50" />}>
          <Content searchParams={searchParams} />
        </Suspense>
      </div>
    </section>
  );
}

async function Content({ searchParams }: { searchParams: PageProps<"/request">["searchParams"] }) {
  const sp = await searchParams;
  const wanted = toId(typeof sp.plan === "string" ? sp.plan : "");
  const plans = await listPublicPlans();

  if (plans.length === 0) {
    return (
      <div className="mt-10 rounded-lg border border-dashed border-zinc-300 px-6 py-14 text-center">
        <p className="text-sm text-zinc-600">{NO_PLANS_MESSAGE}</p>
      </div>
    );
  }

  const selected = plans.find((p) => p.id === wanted) ?? null;
  const options = plans.map((p) => ({
    id: p.id,
    label: `${p.name} — ${formatPrice(p.priceMinor, p.currency)} / ${periodWord(p.billingPeriod)}`,
  }));

  return (
    <div className="mt-10 grid gap-10 lg:grid-cols-[1fr_20rem]">
      <div className="max-w-2xl space-y-6">
        {wanted !== null && !selected && <Alert tone="warning">The plan you picked is no longer available. Please choose another plan below.</Alert>}
        <RequestForm plans={options} selectedPlanId={selected?.id ?? null} />
      </div>
      <aside className="h-fit space-y-6 lg:sticky lg:top-24">
        {selected && <PlanSummary plan={selected} />}
        <div className="rounded-lg border border-zinc-200 bg-zinc-50 p-5 text-sm">
          <h2 className="font-medium text-zinc-950">What happens next</h2>
          <ol className="mt-3 list-decimal space-y-1.5 pl-4 text-zinc-600">
            <li>We review your request.</li>
            <li>If approved, you receive payment instructions.</li>
            <li>After payment is verified, your school portal is activated.</li>
          </ol>
        </div>
      </aside>
    </div>
  );
}

function PlanSummary({ plan }: { plan: PublicPlan }) {
  return (
    <div className="rounded-lg border border-zinc-200 p-5">
      <p className="text-xs text-zinc-500">Selected plan</p>
      <h2 className="mt-1 font-semibold text-zinc-950">{plan.name}</h2>
      <p className="mt-2 text-2xl font-semibold tracking-tight text-zinc-950 tabular-nums">
        {formatPrice(plan.priceMinor, plan.currency)} <span className="text-sm font-normal text-zinc-500">/ {periodWord(plan.billingPeriod)}</span>
      </p>
      <ul className="mt-4 space-y-1.5 border-t border-zinc-100 pt-4 text-sm text-zinc-700">
        <li>{storageLabel(plan.storageLimitBytes)}</li>
        <li>{studentLimitLabel(plan.studentLimit)}</li>
        {plan.features.map((f, i) => (
          <li key={i}>{f}</li>
        ))}
      </ul>
    </div>
  );
}
