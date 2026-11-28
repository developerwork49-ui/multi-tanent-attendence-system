import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { publicDb } from "@/lib/db";
import { PLATFORM_TIME_ZONE } from "@/lib/platform";
import { formatPrice, periodWord, storageLabel, studentLimitLabel } from "@/lib/plans";
import { JOURNEY, REQUEST_STATUS_EXPLANATION, REQUEST_STATUS_LABEL, REQUEST_STATUS_TONE, hashStatusToken, isStatusToken, journeyStep, requestRef } from "@/lib/requests";
import { Alert, Badge, formatDateTime } from "@/components/ui";
import { container } from "@/components/site/site-chrome";

/* A private page: never indexed, and the link is not sent to other sites. */
export const metadata: Metadata = {
  title: "Request status",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function RequestStatusPage(props: PageProps<"/request/status/[token]">) {
  return (
    <section>
      <div className={`${container} max-w-3xl py-14 sm:py-16`}>
        <Suspense fallback={<div className="h-96 animate-pulse rounded-lg bg-zinc-50" />}>
          <Status {...props} />
        </Suspense>
      </div>
    </section>
  );
}

async function Status({ params, searchParams }: PageProps<"/request/status/[token]">) {
  const { token } = await params;
  const isNew = (await searchParams).new === "1";
  if (!isStatusToken(token)) notFound();
  const hash = hashStatusToken(token);

  // The database shows the public website only the request matching this token.
  const req = await publicDb(
    (tx) =>
      tx.subscriptionRequest.findFirst({
        where: { statusTokenHash: hash },
        select: {
          id: true,
          status: true,
          schoolName: true,
          contactName: true,
          email: true,
          createdAt: true,
          requestedPlan: { select: { name: true, priceMinor: true, currency: true, billingPeriod: true, storageLimitBytes: true, studentLimit: true } },
          approvedPlan: { select: { name: true } },
        },
      }),
    { requestTokenHash: hash },
  );
  if (!req) notFound();

  const plan = req.requestedPlan;
  const step = journeyStep(req.status);
  const ended = req.status === "REJECTED" || req.status === "CANCELLED";

  return (
    <div className="space-y-8">
      {isNew && (
        <Alert tone="success" title="Your request has been sent">
          Thank you. Please bookmark or copy this page&apos;s address now: it is your private link to follow the request at any time.
        </Alert>
      )}

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm tabular-nums text-zinc-500">{requestRef(req.id)}</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight text-zinc-950">{req.schoolName}</h1>
          <p className="mt-1 text-sm text-zinc-500">Submitted {formatDateTime(req.createdAt, PLATFORM_TIME_ZONE)}</p>
        </div>
        <Badge tone={REQUEST_STATUS_TONE[req.status]} dot>
          {REQUEST_STATUS_LABEL[req.status]}
        </Badge>
      </div>

      <p className="rounded-lg border border-zinc-200 bg-zinc-50 p-5 leading-relaxed text-zinc-700">{REQUEST_STATUS_EXPLANATION[req.status]}</p>

      {!ended && (
        <ol className="grid gap-4 sm:grid-cols-5">
          {JOURNEY.map((s, i) => {
            const state = i < step ? "done" : i === step ? "current" : "todo";
            return (
              <li key={s.key} className={`border-t-2 pt-3 text-sm ${state === "todo" ? "border-zinc-200 text-zinc-400" : "border-zinc-900 text-zinc-950"}`}>
                <span className="block text-xs tabular-nums text-zinc-500">
                  Step {i + 1}
                  {state === "done" && " · done"}
                  {state === "current" && " · now"}
                </span>
                <span className={state === "current" ? "font-medium" : ""}>{s.title}</span>
              </li>
            );
          })}
        </ol>
      )}

      <dl className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm">
        {[
          ["Requested plan", `${plan.name} — ${formatPrice(plan.priceMinor, plan.currency)} / ${periodWord(plan.billingPeriod)}`],
          ["Includes", `${storageLabel(plan.storageLimitBytes)} · ${studentLimitLabel(plan.studentLimit).toLowerCase()}`],
          ...(req.approvedPlan ? [["Approved plan", req.approvedPlan.name]] : []),
          ["Contact person", req.contactName],
          ["Email", req.email],
        ].map(([k, v]) => (
          <div key={k} className="grid grid-cols-3 gap-4 px-5 py-3">
            <dt className="text-zinc-500">{k}</dt>
            <dd className="col-span-2 text-zinc-950">{v}</dd>
          </div>
        ))}
      </dl>

      <p className="text-xs text-zinc-500">Keep this link private: anyone with it can see the status of this request.</p>
    </div>
  );
}
