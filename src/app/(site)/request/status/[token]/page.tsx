import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { publicDb } from "@/lib/db";
import { PLATFORM_TIME_ZONE } from "@/lib/platform";
import { PAYMENT_METHOD_LABEL, minorToInput } from "@/lib/billing";
import { dbToDateOnly, todayInZone } from "@/lib/dates";
import { formatPrice, periodWord, storageLabel, studentLimitLabel } from "@/lib/plans";
import {
  JOURNEY,
  REQUEST_STATUS_EXPLANATION,
  REQUEST_STATUS_LABEL,
  REQUEST_STATUS_TONE,
  setupExpired,
  hashStatusToken,
  isStatusToken,
  journeyStep,
  requestRef,
} from "@/lib/requests";
import { getPlatformSettings } from "@/lib/settings";
import { Alert, Badge, ButtonLink, formatDateTime, type Tone } from "@/components/ui";
import { container } from "@/components/site/site-chrome";
import { PaymentForm } from "@/components/payment-form";
import { submitPayment } from "../../../actions";

/* A private page: never indexed, and the link is not sent to other sites. */
export const metadata: Metadata = {
  title: "Request status",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const PAYMENT_TONE: Record<string, Tone> = { PENDING: "amber", APPROVED: "green", REJECTED: "red" };
const PAYMENT_LABEL: Record<string, string> = { PENDING: "Being verified", APPROVED: "Verified", REJECTED: "Not accepted" };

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
  const sp = await searchParams;
  if (!isStatusToken(token)) notFound();
  const hash = hashStatusToken(token);

  // The database shows the public website only the request matching this token.
  const req = await publicDb(
    (tx) =>
      tx.subscriptionRequest.findFirst({
        where: { statusTokenHash: hash },
        select: {
          id: true,
          type: true,
          status: true,
          schoolName: true,
          contactName: true,
          email: true,
          createdAt: true,
          decisionNote: true,
          amountDueMinor: true,
          currency: true,
          activatedAt: true,
          setupCompletedAt: true,
          adminUserId: true,
          requestedPlanId: true,
          requestedPlan: { select: { name: true, priceMinor: true, currency: true, billingPeriod: true, storageLimitBytes: true, studentLimit: true } },
          approvedPlan: { select: { id: true, name: true, priceMinor: true, currency: true, billingPeriod: true, storageLimitBytes: true, studentLimit: true } },
          payments: {
            orderBy: { id: "desc" },
            select: { id: true, status: true, amountMinor: true, currency: true, method: true, reference: true, paidOn: true, reviewNote: true, createdAt: true },
          },
        },
      }),
    { requestTokenHash: hash },
  );
  if (!req || req.type !== "NEW_SCHOOL") notFound();
  const settings = await getPlatformSettings();

  const plan = req.approvedPlan ?? req.requestedPlan;
  const step = journeyStep(req.status);
  const ended = req.status === "REJECTED" || req.status === "CANCELLED";
  const ref = requestRef(req.id);
  const changedPlan = req.approvedPlan && req.approvedPlan.id !== req.requestedPlanId;
  const setupOpen =
    req.status === "COMPLETED" && !req.setupCompletedAt && req.adminUserId && req.activatedAt && !setupExpired(req.activatedAt);
  const lastRejected = req.status === "AWAITING_PAYMENT" ? req.payments.find((p) => p.status === "REJECTED") : undefined;

  return (
    <div className="space-y-8">
      {sp.new === "1" && (
        <Alert tone="success" title="Your request has been sent">
          Thank you. Please bookmark or copy this page&apos;s address now: it is your private link to follow the request at any time.
        </Alert>
      )}
      {sp.sent === "1" && req.status === "PAYMENT_SUBMITTED" && (
        <Alert tone="success" title="Payment details received">
          Thank you. We are verifying your payment now. This is not yet a confirmation: this page will show the result.
        </Alert>
      )}

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm tabular-nums text-zinc-500">{ref}</p>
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

      {req.status === "REJECTED" && req.decisionNote && (
        <Alert tone="error" title="Reason">
          {req.decisionNote}
        </Alert>
      )}

      {/* Step 4: payment */}
      {req.status === "AWAITING_PAYMENT" && req.amountDueMinor !== null && req.currency && (
        <div className="space-y-6 rounded-lg border border-zinc-200 p-6">
          <div>
            <h2 className="text-lg font-semibold text-zinc-950">Payment</h2>
            <p className="mt-1 text-sm text-zinc-600">
              Amount due: <span className="font-semibold tabular-nums text-zinc-950">{formatPrice(req.amountDueMinor, req.currency)}</span>
              {changedPlan && <span> · for the {req.approvedPlan!.name} plan, which differs from the plan you requested</span>}
            </p>
            {req.decisionNote && <p className="mt-2 whitespace-pre-line text-sm text-zinc-600">Note from us: {req.decisionNote}</p>}
          </div>
          {lastRejected?.reviewNote && (
            <Alert tone="warning" title="We could not verify your last payment">
              {lastRejected.reviewNote} Please check the details and send them again.
            </Alert>
          )}
          {req.amountDueMinor > 0 && (
            <>
              <div className="rounded-md bg-zinc-50 p-4 text-sm">
                <h3 className="font-medium text-zinc-950">How to pay</h3>
                <p className="mt-2 whitespace-pre-line leading-relaxed text-zinc-700">
                  {settings.paymentInstructions ?? "We will contact you with the payment details by email or phone."}
                </p>
                <p className="mt-3 text-zinc-600">
                  Please mention your reference <span className="font-medium tabular-nums text-zinc-950">{ref}</span> with the payment.
                </p>
              </div>
              <div>
                <h3 className="mb-4 font-medium text-zinc-950">Already paid? Send us the details</h3>
                <PaymentForm
                  action={submitPayment}
                  hidden={{ token }}
                  amount={minorToInput(req.amountDueMinor)}
                  currency={req.currency}
                  today={todayInZone(PLATFORM_TIME_ZONE)}
                />
              </div>
            </>
          )}
        </div>
      )}

      {/* Step 5: access */}
      {req.status === "COMPLETED" && (
        <div className="rounded-lg border border-zinc-200 p-6">
          <h2 className="text-lg font-semibold text-zinc-950">Your school portal</h2>
          {setupOpen ? (
            <>
              <p className="mt-1 text-sm text-zinc-600">Choose a password to finish setting up your School Admin login.</p>
              <ButtonLink href={`/request/status/${token}/setup`} className="mt-4">
                Set up your login
              </ButtonLink>
            </>
          ) : (
            <>
              <p className="mt-1 text-sm text-zinc-600">
                {req.setupCompletedAt ? "Your login is set up." : "Please contact us to receive your login."} Sign in to manage your school.
              </p>
              <ButtonLink href="/login" className="mt-4">
                Log in
              </ButtonLink>
            </>
          )}
        </div>
      )}

      <dl className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm">
        {[
          [req.approvedPlan ? "Plan" : "Requested plan", `${plan.name} — ${formatPrice(plan.priceMinor, plan.currency)} / ${periodWord(plan.billingPeriod)}`],
          ["Includes", `${storageLabel(plan.storageLimitBytes)} · ${studentLimitLabel(plan.studentLimit).toLowerCase()}`],
          ...(changedPlan ? [["Requested plan", req.requestedPlan.name]] : []),
          ["Contact person", req.contactName],
          ["Email", req.email],
        ].map(([k, v]) => (
          <div key={k} className="grid grid-cols-3 gap-4 px-5 py-3">
            <dt className="text-zinc-500">{k}</dt>
            <dd className="col-span-2 text-zinc-950">{v}</dd>
          </div>
        ))}
      </dl>

      {req.payments.length > 0 && (
        <div>
          <h2 className="mb-3 text-sm font-semibold text-zinc-950">Payments you sent</h2>
          <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200 text-sm">
            {req.payments.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3">
                <span className="text-zinc-700">
                  <span className="font-medium tabular-nums text-zinc-950">{formatPrice(p.amountMinor, p.currency)}</span> · {PAYMENT_METHOD_LABEL[p.method]} · ref {p.reference} ·{" "}
                  {dbToDateOnly(p.paidOn)}
                </span>
                <Badge tone={PAYMENT_TONE[p.status]} dot>
                  {PAYMENT_LABEL[p.status]}
                </Badge>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="text-xs text-zinc-500">Keep this link private: anyone with it can see the status of this request.</p>
    </div>
  );
}
