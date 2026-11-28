import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { getPlatformSettings } from "@/lib/settings";
import { container } from "@/components/site/site-chrome";
import { ContactForm } from "@/components/site/forms";

export const metadata: Metadata = {
  title: "Contact",
  description: "Questions about plans or your school's needs? Send us a message.",
};

export default function ContactPage() {
  return (
    <>
      <section className="border-b border-zinc-200">
        <div className={`${container} py-16 sm:py-20`}>
          <h1 className="text-4xl font-semibold tracking-tight text-zinc-950 sm:text-5xl">Contact us</h1>
          <p className="mt-4 max-w-2xl text-lg text-zinc-600">Questions about plans, setup or your school&apos;s needs? Send us a message and we will get back to you.</p>
        </div>
      </section>

      <section>
        <div className={`${container} grid gap-12 py-14 lg:grid-cols-[18rem_1fr]`}>
          <aside className="space-y-8 text-sm">
            <Suspense fallback={null}>
              <Details />
            </Suspense>
            <div>
              <h2 className="font-medium text-zinc-950">Ready to start?</h2>
              <p className="mt-1 text-zinc-600">
                Choose a plan on the{" "}
                <Link href="/pricing" className="font-medium text-zinc-950 underline decoration-zinc-300 underline-offset-4 hover:decoration-zinc-950">
                  pricing page
                </Link>{" "}
                and send a request.
              </p>
            </div>
            <div>
              <h2 className="font-medium text-zinc-950">Already a customer?</h2>
              <p className="mt-1 text-zinc-600">
                <Link href="/login" className="font-medium text-zinc-950 underline decoration-zinc-300 underline-offset-4 hover:decoration-zinc-950">
                  Log in
                </Link>{" "}
                to your school portal.
              </p>
            </div>
          </aside>

          <div className="max-w-2xl rounded-lg border border-zinc-200 p-6 sm:p-8">
            <h2 className="mb-6 text-lg font-semibold text-zinc-950">Send a message</h2>
            <ContactForm />
          </div>
        </div>
      </section>
    </>
  );
}

async function Details() {
  const s = await getPlatformSettings();
  if (!s.supportEmail && !s.supportPhone) return null;
  return (
    <div>
      <h2 className="font-medium text-zinc-950">Reach us directly</h2>
      <dl className="mt-2 space-y-1.5 text-zinc-600">
        {s.supportEmail && (
          <div>
            <dt className="sr-only">Email</dt>
            <dd>
              <a href={`mailto:${s.supportEmail}`} className="hover:text-zinc-950">
                {s.supportEmail}
              </a>
            </dd>
          </div>
        )}
        {s.supportPhone && (
          <div>
            <dt className="sr-only">Phone</dt>
            <dd>{s.supportPhone}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}
