import type { Metadata } from "next";
import { ButtonLink } from "@/components/ui";
import { container } from "@/components/site/site-chrome";

export const metadata: Metadata = {
  title: "How it works",
  description: "From choosing a plan to using your school portal: how registration, approval and payment work.",
};

const STEPS: [string, string][] = [
  ["Choose a plan", "Compare the plans on the pricing page and pick the storage and student capacity that fits your school. You can upgrade later."],
  [
    "Submit a registration request",
    "Fill in a short form with your school's name and a contact person. You receive a private link where you can follow your request at any time.",
  ],
  [
    "Wait for approval",
    "We review your request and may contact you to confirm details. If another plan suits you better, we will discuss it with you before approving.",
  ],
  [
    "Complete payment",
    "When your request is approved you receive payment instructions and the exact amount due. After paying, you send us the payment reference so we can verify it.",
  ],
  [
    "Receive school portal access",
    "As soon as the payment is verified, your school portal is activated and you receive your login details. You can then add classes, students and start taking attendance.",
  ],
];

export default function HowItWorksPage() {
  return (
    <>
      <section className="border-b border-zinc-200">
        <div className={`${container} py-16 sm:py-20`}>
          <h1 className="max-w-3xl text-4xl font-semibold tracking-tight text-zinc-950 sm:text-5xl">How it works</h1>
          <p className="mt-4 max-w-2xl text-lg text-zinc-600">Getting your school started takes five steps. You stay informed at every one of them.</p>
        </div>
      </section>

      <section>
        <div className={`${container} grid gap-12 py-14 lg:grid-cols-[1fr_20rem]`}>
          <ol className="relative space-y-10">
            {STEPS.map(([title, text], i) => (
              <li key={title} className="grid grid-cols-[2.5rem_1fr] gap-4">
                <span className="flex h-10 w-10 items-center justify-center rounded-full border border-zinc-300 text-sm font-medium tabular-nums text-zinc-950">
                  {i + 1}
                </span>
                <div className="pt-1.5">
                  <h2 className="text-lg font-semibold text-zinc-950">{title}</h2>
                  <p className="mt-2 max-w-2xl leading-relaxed text-zinc-600">{text}</p>
                </div>
              </li>
            ))}
          </ol>

          <aside className="h-fit rounded-lg border border-zinc-200 bg-zinc-50 p-6">
            <h2 className="font-semibold text-zinc-950">Good to know</h2>
            <p className="mt-3 text-sm leading-relaxed text-zinc-600">
              Submitting a registration request <strong className="font-medium text-zinc-950">does not activate a subscription and does not charge you</strong>. Nothing is due until your
              request has been approved and you have received payment instructions.
            </p>
            <p className="mt-3 text-sm leading-relaxed text-zinc-600">
              Your school portal is activated only after your payment has been verified, so you always know exactly where you stand.
            </p>
            <ButtonLink href="/pricing" className="mt-6 w-full">
              Choose a plan
            </ButtonLink>
          </aside>
        </div>
      </section>
    </>
  );
}
