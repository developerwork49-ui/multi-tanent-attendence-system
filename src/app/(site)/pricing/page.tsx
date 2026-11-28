import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { listPublicPlans } from "@/lib/plans";
import { container } from "@/components/site/site-chrome";
import { PlanCards } from "@/components/site/plan-cards";

export const metadata: Metadata = {
  title: "Pricing",
  description: "Plans with clear storage and student limits. Request a plan; nothing is charged until your request is approved.",
};

const NOTES: [string, string][] = [
  ["No automatic charges", "Requesting a plan does not start a subscription or charge you. We review every request first."],
  ["Pay after approval", "Once your request is approved you receive payment instructions and the exact amount due."],
  ["Upgrade any time", "Move to a larger plan whenever you need. All your existing students and attendance stay exactly as they are."],
];

export default function PricingPage() {
  return (
    <>
      <section className="border-b border-zinc-200">
        <div className={`${container} py-16 text-center sm:py-20`}>
          <h1 className="text-4xl font-semibold tracking-tight text-zinc-950 sm:text-5xl">Simple plans for every school</h1>
          <p className="mx-auto mt-4 max-w-2xl text-lg text-zinc-600">
            Each plan includes a storage allowance and a maximum number of students. Pick the one that fits your school today.
          </p>
        </div>
      </section>

      <section>
        <div className={`${container} py-14`}>
          <Suspense fallback={<div className="h-96 animate-pulse rounded-lg bg-zinc-50" />}>
            <Plans />
          </Suspense>
        </div>
      </section>

      <section className="border-t border-zinc-200 bg-zinc-50">
        <div className={`${container} grid gap-8 py-14 sm:grid-cols-3`}>
          {NOTES.map(([title, text]) => (
            <div key={title}>
              <h2 className="font-medium text-zinc-950">{title}</h2>
              <p className="mt-2 text-sm leading-relaxed text-zinc-600">{text}</p>
            </div>
          ))}
        </div>
        <p className={`${container} pb-14 text-sm text-zinc-600`}>
          Need something different?{" "}
          <Link href="/contact" className="font-medium text-zinc-950 underline decoration-zinc-300 underline-offset-4 hover:decoration-zinc-950">
            Contact us
          </Link>{" "}
          and tell us about your school.
        </p>
      </section>
    </>
  );
}

async function Plans() {
  const plans = await listPublicPlans();
  return <PlanCards plans={plans} />;
}
