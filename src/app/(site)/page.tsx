import Link from "next/link";
import { Suspense } from "react";
import { listPublicPlans } from "@/lib/plans";
import { ButtonLink } from "@/components/ui";
import { container } from "@/components/site/site-chrome";
import { PlanCards } from "@/components/site/plan-cards";
import { RegisterPreview } from "@/components/site/register-preview";
import { JOURNEY } from "@/lib/requests";

const FEATURES: [string, string][] = [
  ["Card and QR attendance", "Students scan their ID card at the counter using a webcam or a handheld barcode scanner. Attendance is marked in a second."],
  ["Digital attendance register", "A monthly register for every class with P and A marks, daily totals and one-click export, just like the paper one."],
  ["Student records", "Add students one by one or import hundreds at once from an Excel file. Admission numbers keep every record unique."],
  ["Self-service ID cards", "Students make and print their own double-sided QR ID card with their CNIC and date of birth. A lost card can be replaced in one click."],
  ["Separate, private data", "Every school's records are kept apart and protected by the database itself, not just by the app."],
  ["Clear plans and limits", "See exactly how much storage and how many students your plan includes, and upgrade when your school grows."],
];

export default function HomePage() {
  return (
    <>
      {/* Hero */}
      <section className="border-b border-zinc-200">
        <div className={`${container} grid items-center gap-12 py-16 sm:py-20 lg:grid-cols-[1fr_1.05fr] lg:py-24`}>
          <div>
            <p className="text-sm font-medium text-zinc-500">School management and attendance</p>
            <h1 className="mt-3 text-4xl font-semibold tracking-tight text-zinc-950 sm:text-5xl sm:leading-[1.1]">
              Attendance and student records, in one simple system.
            </h1>
            <p className="mt-5 max-w-xl text-lg leading-relaxed text-zinc-600">
              Card scanning at the counter, a digital register for every class, and secure, separate records for each school. Built for school offices that need things to just work.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <ButtonLink href="/pricing" size="lg">
                View plans
              </ButtonLink>
              <ButtonLink href="/how-it-works" variant="secondary" size="lg">
                How it works
              </ButtonLink>
            </div>
            <p className="mt-4 text-sm text-zinc-500">Nothing is charged until your request is approved and your payment is confirmed.</p>
          </div>
          <RegisterPreview />
        </div>
      </section>

      {/* Features */}
      <section className="border-b border-zinc-200">
        <div className={`${container} py-16 sm:py-20`}>
          <div className="max-w-2xl">
            <h2 className="text-2xl font-semibold tracking-tight text-zinc-950 sm:text-3xl">Everything the school office needs</h2>
            <p className="mt-3 text-zinc-600">Practical tools for daily attendance and student administration, without complicated setup.</p>
          </div>
          <div className="mt-10 overflow-hidden rounded-lg border border-zinc-200">
            <dl className="-ml-px -mt-px grid sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map(([title, text]) => (
                <div key={title} className="border-l border-t border-zinc-200 p-6">
                  <dt className="font-medium text-zinc-950">{title}</dt>
                  <dd className="mt-2 text-sm leading-relaxed text-zinc-600">{text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </section>

      {/* How it works (short) */}
      <section className="border-b border-zinc-200 bg-zinc-50">
        <div className={`${container} py-16 sm:py-20`}>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="max-w-2xl">
              <h2 className="text-2xl font-semibold tracking-tight text-zinc-950 sm:text-3xl">How to get started</h2>
              <p className="mt-3 text-zinc-600">Five simple steps from choosing a plan to using your school portal.</p>
            </div>
            <Link href="/how-it-works" className="text-sm font-medium text-zinc-600 transition-colors hover:text-zinc-950">
              Read the details <span aria-hidden>→</span>
            </Link>
          </div>
          <ol className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-5">
            {JOURNEY.map((step, i) => (
              <li key={step.key} className="border-t-2 border-zinc-900 pt-4">
                <p className="text-sm tabular-nums text-zinc-500">Step {i + 1}</p>
                <p className="mt-1 font-medium text-zinc-950">{step.title}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Plans */}
      <section className="border-b border-zinc-200">
        <div className={`${container} py-16 sm:py-20`}>
          <div className="mb-10 max-w-2xl">
            <h2 className="text-2xl font-semibold tracking-tight text-zinc-950 sm:text-3xl">Plans</h2>
            <p className="mt-3 text-zinc-600">Choose the storage and student capacity your school needs. You can upgrade later without losing any data.</p>
          </div>
          <Suspense fallback={<div className="h-80 animate-pulse rounded-lg bg-zinc-50" />}>
            <Plans />
          </Suspense>
        </div>
      </section>

      {/* Closing call to action */}
      <section className="bg-zinc-950">
        <div className={`${container} flex flex-wrap items-center justify-between gap-6 py-14`}>
          <div>
            <h2 className="text-2xl font-semibold tracking-tight text-white">Ready to bring your school online?</h2>
            <p className="mt-2 text-zinc-400">Choose a plan and send a request. We will take it from there.</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <ButtonLink href="/pricing" variant="secondary" size="lg">
              Choose a plan
            </ButtonLink>
            <ButtonLink href="/contact" variant="inverse" size="lg">
              Contact us
            </ButtonLink>
          </div>
        </div>
      </section>
    </>
  );
}

async function Plans() {
  const plans = await listPublicPlans();
  return <PlanCards plans={plans} />;
}
