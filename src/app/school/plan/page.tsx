import type { Metadata } from "next";
import { Suspense } from "react";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { PAYMENT_METHOD_LABEL, isCurrent, minorToInput } from "@/lib/billing";
import { dbToDateOnly, todayInZone } from "@/lib/dates";
import { formatBytes } from "@/lib/format";
import { formatPrice, periodWord, storageLabel, studentLimitLabel } from "@/lib/plans";
import { REQUEST_STATUS_LABEL, REQUEST_STATUS_TONE, requestRef } from "@/lib/requests";
import { getPlatformSettings } from "@/lib/settings";
import { saveUsageIfStale, storageStatus } from "@/lib/storage";
import { PageSkeleton } from "@/components/page-skeleton";
import { StorageMeter, SubscriptionBadge } from "@/components/billing-ui";
import { ActionButton } from "@/components/action-button";
import { PaymentForm } from "@/components/payment-form";
import { Alert, Badge, Card, CardHeader, Meter, PageHeader, formatDate, formatDateTime } from "@/components/ui";
import { cancelUpgrade, requestRenewal, submitUpgradePayment } from "./actions";
import { UpgradeForm, type PlanOption } from "./upgrade-form";

export const metadata: Metadata = { title: "My plan" };

export default function MyPlanPage() {
  return (
    <>
      <PageHeader title="My plan" description="Your subscription, its limits, and plan changes." />
      <Suspense fallback={<PageSkeleton />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  const user = await requireSchoolAdmin();
  const tz = user.school.timezone;
  const d = await schoolDb(user, async (tx) => {
    const schoolId = user.school.id;
    const [sub, latest, students, storage, plans, requests, cached] = await Promise.all([
      tx.subscription.findFirst({ where: { schoolId, status: { in: ["ACTIVE", "TRIAL"] } }, include: { plan: true }, orderBy: { startsAt: "desc" } }),
      tx.subscription.findFirst({ where: { schoolId, status: { in: ["ACTIVE", "TRIAL", "EXPIRED"] } }, include: { plan: true }, orderBy: { endsAt: "desc" } }),
      tx.student.count({ where: { schoolId, status: "ACTIVE" } }),
      storageStatus(tx, user.school.id),
      tx.plan.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { priceMinor: "asc" }] }),
      tx.subscriptionRequest.findMany({
        where: { schoolId },
        orderBy: { id: "desc" },
        take: 6,
        include: {
          requestedPlan: { select: { name: true } },
          approvedPlan: { select: { name: true } },
          payments: { orderBy: { id: "desc" }, select: { id: true, status: true, amountMinor: true, currency: true, method: true, reference: true, paidOn: true, reviewNote: true } },
        },
      }),
      tx.school.findUnique({ where: { id: user.school.id }, select: { storageCalculatedAt: true } }),
    ]);
    return { sub, latest, students, storage, plans, requests, cached };
  });
  await saveUsageIfStale(user.school.id, d.cached?.storageCalculatedAt ?? null, d.storage.total);
  const settings = await getPlatformSettings();

  const sub = d.sub && isCurrent(d.sub) ? d.sub : null;
  // The plan "Renew subscription" asks for: the current one, or the most recent one once expired.
  const renewable = sub ?? d.latest;
  const open = d.requests.find((r) => r.status === "PENDING_REVIEW" || r.status === "AWAITING_PAYMENT" || r.status === "PAYMENT_SUBMITTED") ?? null;
  const past = d.requests.filter((r) => r !== open);
  const studentLimit = sub?.studentLimit ?? null;
  const studentPct = studentLimit ? Math.round((d.students / studentLimit) * 1000) / 10 : null;

  const options: PlanOption[] = d.plans.map((p) => ({
    id: p.id,
    name: p.name,
    price: `${formatPrice(p.priceMinor, p.currency)} / ${periodWord(p.billingPeriod)}`,
    storage: storageLabel(p.storageLimitBytes),
    students: studentLimitLabel(p.studentLimit),
    current: sub?.planId === p.id,
    warning:
      p.studentLimit !== null && d.students > p.studentLimit
        ? `You have ${d.students} active students, more than this plan's ${p.studentLimit}. You would not be able to add students until some are deactivated.`
        : d.storage.total > Number(p.storageLimitBytes)
          ? `You already use ${formatBytes(d.storage.total)}, more than this plan's ${formatBytes(p.storageLimitBytes)}. Attendance would keep working, but new students and photos would be blocked.`
          : null,
  }));

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <Card>
          <CardHeader title="Current plan" />
          <div className="space-y-5 px-5 py-4">
            {sub ? (
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-lg font-semibold text-zinc-950">{sub.plan.name}</p>
                  <p className="text-sm tabular-nums text-zinc-600">
                    {formatPrice(sub.priceMinor, sub.currency)} / {periodWord(sub.plan.billingPeriod)} · valid until {formatDate(sub.endsAt, tz)}
                  </p>
                </div>
                <SubscriptionBadge sub={sub} />
              </div>
            ) : d.latest ? (
              <Alert tone="error" title={`Your ${d.latest.plan.name} subscription expired on ${formatDate(d.latest.endsAt, tz)}`}>
                Attendance (scanner, counter and register) and adding students are paused until it is renewed. You can still sign in, view and download
                everything; no data is deleted.
              </Alert>
            ) : (
              <Alert tone="warning">
                Your school has no active plan. Attendance and adding students are paused until a plan is active. Choose a plan below.
              </Alert>
            )}
            {renewable && !open && (
              <div className="flex flex-wrap items-center gap-3 border-t border-zinc-100 pt-4">
                <ActionButton
                  action={requestRenewal}
                  fields={{}}
                  label="Renew subscription"
                  pendingLabel="Sending…"
                  variant={sub ? "secondary" : "primary"}
                  confirm={`Send a renewal request for ${renewable.plan.name}?`}
                />
                <span className="text-xs text-zinc-500">
                  {`A new ${periodWord(renewable.plan.billingPeriod)} starts on the day the payment is verified.`}
                  {sub && " Days left on the current subscription are not carried over."}
                </span>
              </div>
            )}
            <div className="grid gap-6 sm:grid-cols-2">
              <div className="space-y-2">
                <p className="text-sm font-medium text-zinc-950">Storage</p>
                {d.storage.quota.limit === null ? <p className="text-sm text-zinc-500">{formatBytes(d.storage.total)} used · no limit set</p> : <StorageMeter status={d.storage} compact />}
              </div>
              <div className="space-y-2">
                <p className="text-sm font-medium text-zinc-950">Students</p>
                <div className="flex items-baseline justify-between gap-2 text-sm text-zinc-500">
                  <span>
                    <span className="text-lg font-semibold tabular-nums text-zinc-950">{d.students.toLocaleString("en-US")}</span> of{" "}
                    {studentLimit === null ? "unlimited" : studentLimit.toLocaleString("en-US")} active
                  </span>
                  {studentPct !== null && <span className="font-medium tabular-nums text-zinc-700">{studentPct}%</span>}
                </div>
                {studentPct !== null && <Meter percent={studentPct} tone={studentPct >= 100 ? "full" : studentPct >= 80 ? "warning" : "ok"} label="Students used" />}
              </div>
            </div>
          </div>
        </Card>

        {open ? (
          <Card>
            <CardHeader
              title={`Plan change ${requestRef(open.id)}`}
              actions={
                <Badge tone={REQUEST_STATUS_TONE[open.status]} dot>
                  {REQUEST_STATUS_LABEL[open.status]}
                </Badge>
              }
            />
            <div className="space-y-5 px-5 py-4 text-sm">
              <p className="text-zinc-700">
                Requested: <span className="font-medium text-zinc-950">{open.requestedPlan.name}</span>
                {open.approvedPlan && open.approvedPlan.name !== open.requestedPlan.name && (
                  <>
                    {" "}
                    · approved instead: <span className="font-medium text-zinc-950">{open.approvedPlan.name}</span>
                  </>
                )}
              </p>
              {open.status === "PENDING_REVIEW" && <p className="text-zinc-600">We are reviewing your request. You will see the decision here and under Notifications.</p>}
              {open.decisionNote && open.status !== "PENDING_REVIEW" && <p className="whitespace-pre-line text-zinc-600">Note from us: {open.decisionNote}</p>}

              {open.status === "AWAITING_PAYMENT" && open.amountDueMinor !== null && open.currency && (
                <>
                  <p className="text-zinc-700">
                    Amount due: <span className="font-semibold tabular-nums text-zinc-950">{formatPrice(open.amountDueMinor, open.currency)}</span>
                  </p>
                  {open.payments.find((p) => p.status === "REJECTED")?.reviewNote && (
                    <Alert tone="warning" title="We could not verify your last payment">
                      {open.payments.find((p) => p.status === "REJECTED")?.reviewNote} Please send the details again.
                    </Alert>
                  )}
                  <div className="rounded-md bg-zinc-50 p-4">
                    <h3 className="font-medium text-zinc-950">How to pay</h3>
                    <p className="mt-2 whitespace-pre-line leading-relaxed text-zinc-700">{settings.paymentInstructions ?? "We will contact you with the payment details."}</p>
                    <p className="mt-3 text-zinc-600">
                      Please mention <span className="font-medium tabular-nums text-zinc-950">{requestRef(open.id)}</span> with the payment.
                    </p>
                  </div>
                  <div>
                    <h3 className="mb-4 font-medium text-zinc-950">Already paid? Send us the details</h3>
                    <PaymentForm
                      action={submitUpgradePayment}
                      hidden={{ requestId: String(open.id) }}
                      amount={minorToInput(open.amountDueMinor)}
                      currency={open.currency}
                      today={todayInZone(tz)}
                    />
                  </div>
                </>
              )}

              {open.status === "PAYMENT_SUBMITTED" && (
                <p className="text-zinc-700">We received your payment details and are verifying them. Your new plan starts as soon as the payment is confirmed.</p>
              )}

              {(open.status === "PENDING_REVIEW" || open.status === "AWAITING_PAYMENT") && (
                <div className="border-t border-zinc-100 pt-4">
                  <ActionButton action={cancelUpgrade} fields={{ requestId: open.id }} label="Cancel this request" confirm="Cancel the plan change?" variant="danger" />
                </div>
              )}
            </div>
          </Card>
        ) : (
          <Card>
            <CardHeader title="Change plan" description="Choose a plan and send a request. Your current plan stays active until the change is complete." />
            <div className="px-5 py-4">
              {options.length === 0 ? <p className="text-sm text-zinc-500">No plans are available right now.</p> : <UpgradeForm plans={options} />}
            </div>
          </Card>
        )}
      </div>

      <div className="space-y-6">
        <Card>
          <CardHeader title="How plan changes work" />
          <ol className="list-decimal space-y-1.5 py-4 pl-9 pr-5 text-sm text-zinc-600">
            <li>Choose a plan (or click Renew subscription) and send the request.</li>
            <li>We review it and tell you the amount due.</li>
            <li>Pay and send us the payment details here.</li>
            <li>After we verify the payment, the new plan starts that day and runs for one full billing period. The old plan ends at that moment; its remaining days are not carried over.</li>
          </ol>
          <p className="border-t border-zinc-100 px-5 py-3 text-xs text-zinc-500">
            Your students, classes and attendance are never deleted or reset. A new plan replaces the old limits: a 1.5 GB plan gives 1.5 GB in total.
          </p>
        </Card>

        {past.length > 0 && (
          <Card>
            <CardHeader title="Earlier requests" />
            <ul className="divide-y divide-zinc-100 text-sm">
              {past.map((r) => (
                <li key={r.id} className="space-y-1 px-5 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="tabular-nums text-zinc-950">{requestRef(r.id)}</span>
                    <Badge tone={REQUEST_STATUS_TONE[r.status]}>{REQUEST_STATUS_LABEL[r.status]}</Badge>
                  </div>
                  <p className="text-zinc-600">
                    {(r.approvedPlan ?? r.requestedPlan).name} · {formatDateTime(r.createdAt, tz)}
                  </p>
                  {r.status === "REJECTED" && r.decisionNote && <p className="text-xs text-zinc-500">Reason: {r.decisionNote}</p>}
                  {r.payments
                    .filter((p) => p.status === "APPROVED")
                    .map((p) => (
                      <p key={p.id} className="text-xs text-zinc-500">
                        Paid {formatPrice(p.amountMinor, p.currency)} · {PAYMENT_METHOD_LABEL[p.method]} · {dbToDateOnly(p.paidOn)}
                      </p>
                    ))}
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </div>
  );
}
