import type { Metadata } from "next";
import { Suspense } from "react";
import { getPlatformSettings } from "@/lib/settings";
import { ButtonLink } from "@/components/ui";
import { container } from "@/components/site/site-chrome";

export const metadata: Metadata = {
  title: "About us",
  description: "Why we build practical school management and attendance software, and how we look after your data.",
};

const PRINCIPLES: [string, string][] = [
  ["Practical first", "Every screen is designed for the people who use it every morning: office staff, counter operators and school administrators."],
  ["Your data stays yours", "Each school's records are kept separate. Other schools can never see them, and upgrades never delete or reset anything."],
  ["Clear and honest pricing", "Plans state exactly what is included. You are never charged before your request is approved and payment is confirmed."],
  ["Reliable every day", "Taking attendance is the most important job of the system, so it keeps working even when storage is full."],
];

export default function AboutPage() {
  return (
    <>
      <section className="border-b border-zinc-200">
        <div className={`${container} py-16 sm:py-20`}>
          <p className="text-sm font-medium text-zinc-500">About us</p>
          <h1 className="mt-3 max-w-3xl text-4xl font-semibold tracking-tight text-zinc-950 sm:text-5xl">Software that makes the school office simpler.</h1>
          <Suspense fallback={<p className="mt-5 h-16 max-w-2xl" />}>
            <Intro />
          </Suspense>
        </div>
      </section>

      <section>
        <div className={`${container} py-14`}>
          <h2 className="text-2xl font-semibold tracking-tight text-zinc-950">What we believe</h2>
          <div className="mt-8 grid gap-x-10 gap-y-8 sm:grid-cols-2">
            {PRINCIPLES.map(([title, text]) => (
              <div key={title} className="border-t border-zinc-200 pt-5">
                <h3 className="font-medium text-zinc-950">{title}</h3>
                <p className="mt-2 leading-relaxed text-zinc-600">{text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="border-t border-zinc-200 bg-zinc-50">
        <div className={`${container} flex flex-wrap items-center justify-between gap-6 py-12`}>
          <p className="max-w-xl text-zinc-600">Have a question about your school&apos;s needs? We are happy to help you choose the right plan.</p>
          <div className="flex gap-3">
            <ButtonLink href="/contact" variant="secondary">
              Contact us
            </ButtonLink>
            <ButtonLink href="/pricing">See plans</ButtonLink>
          </div>
        </div>
      </section>
    </>
  );
}

async function Intro() {
  const { platformName } = await getPlatformSettings();
  return (
    <p className="mt-5 max-w-2xl text-lg leading-relaxed text-zinc-600">
      {platformName} brings attendance, student records and school administration together in one clean, dependable system. We focus on the everyday work of
      schools: marking attendance quickly, keeping accurate registers, and giving administrators a clear view of their school.
    </p>
  );
}
