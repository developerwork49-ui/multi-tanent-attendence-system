import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb, type Tx } from "@/lib/db";
import { toId } from "@/lib/form";
import { PLATFORM_TIME_ZONE } from "@/lib/platform";
import { PAYMENT_METHOD_LABEL, isCurrent, minorToInput } from "@/lib/billing";
import { dbToDateOnly } from "@/lib/dates";
import { formatBytes } from "@/lib/format";
import { formatPrice, periodWord, storageLabel, studentLimitLabel } from "@/lib/plans";
import { REQUEST_STATUS_EXPLANATION, REQUEST_STATUS_LABEL, REQUEST_STATUS_TONE, REQUEST_TYPE_LABEL, requestRef } from "@/lib/requests";
import { getPlatformSettings } from "@/lib/settings";
import { slugify } from "@/lib/slug";
import { measureUsage } from "@/lib/storage";
import { TIME_ZONES, utcOffsetLabel } from "@/lib/timezones";
import { PageSkeleton } from "@/components/page-skeleton";
import { Badge, Card, CardHeader, Crumbs, PageHeader, formatDateTime, linkClass, type Tone } from "@/components/ui";
import { ActivateForm, ApproveForm, RejectForm, type PlanChoice } from "./review-forms";

export const metadata: Metadata = { title: "Request" };

export default function RequestDetailPage(props: PageProps<"/super-admin/requests/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Detail {...props} />
    </Suspense>
  );
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="divide-y divide-zinc-100 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="grid grid-cols-3 gap-4 px-5 py-3">
          <dt className="text-zinc-500">{k}</dt>
          <dd className="col-span-2 break-words text-zinc-950">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const SUBMISSION_TONE: Record<string, Tone> = { PENDING: "amber", APPROVED: "green", REJECTED: "red" };
const SUBMISSION_LABEL: Record<string, string> = { PENDING: "Waiting for verification", APPROVED: "Verified", REJECTED: "Rejected" };

/** A web name based on the school's name that no other school uses yet. */
async function freeSlug(tx: Tx, name: string): Promise<string> {
  const base = (slugify(name) || "school").slice(0, 70);
  const taken = new Set((await tx.school.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } })).map((s) => s.slug));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

async function Detail({ params }: PageProps<"/super-admin/requests/[id]">) {
  const user = await requireSuperAdmin();
  const id = toId((await params).id);
  if (!id) notFound();
  const settings = await getPlatformSettings();

  const data = await platformDb(user, async (tx) => {
    const r = await tx.subscriptionRequest.findUnique({
      where: { id },
      include: {
        requestedPlan: true,
        approvedPlan: true,
        reviewedBy: { select: { fullName: true } },
        requestedBy: { select: { fullName: true, email: true } },
        adminUser: { select: { email: true, fullName: true } },
        school: { select: { id: true, name: true, storageQuotaOverrideBytes: true } },
        emails: { select: { id: true, kind: true, toAddress: true, status: true }, orderBy: { id: "asc" } },
        payments: {
          orderBy: { id: "desc" },
          select: {
            id: true,
            status: true,
            amountMinor: true,
            currency: true,
            method: true,
            reference: true,
            paidOn: true,
            payerName: true,
            note: true,
            proofContentType: true,
            proofBytes: true,
            reviewNote: true,
            createdAt: true,
          },
        },
      },
    });
    if (!r) return null;
    const plans = await tx.plan.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { priceMinor: "asc" }] });

    // Upgrades: what the school has and uses today, to spot a too-small plan.
    let current: { plan: string; students: number; usedBytes: number } | null = null;
    if (r.type === "UPGRADE" && r.schoolId) {
      const [sub, students, usage] = await Promise.all([
        tx.subscription.findFirst({ where: { schoolId: r.schoolId, status: { in: ["ACTIVE", "TRIAL"] } }, include: { plan: { select: { name: true } } } }),
        tx.student.count({ where: { schoolId: r.schoolId, status: "ACTIVE" } }),
        measureUsage(tx, r.schoolId),
      ]);
      current = { plan: sub && isCurrent(sub) ? sub.plan.name : "No current plan", students, usedBytes: usage.total };
    }
    const slug = r.type === "NEW_SCHOOL" && r.status !== "COMPLETED" ? await freeSlug(tx, r.schoolName) : "";
    return { r, plans, current, slug };
  });
  if (!data) notFound();
  const { r, plans, current, slug } = data;
  const pendingPayment = r.payments.find((p) => p.status === "PENDING") ?? null;
  const open = r.status === "PENDING_REVIEW" || r.status === "AWAITING_PAYMENT" || r.status === "PAYMENT_SUBMITTED";

  const choices: PlanChoice[] = plans.map((p) => {
    let warning: string | null = null;
    if (current && p.studentLimit !== null && current.students > p.studentLimit) {
      warning = `The school has ${current.students} active students, more than this plan's limit of ${p.studentLimit}.`;
    } else if (current && current.usedBytes > Number(p.storageLimitBytes)) {
      warning = `The school already uses ${formatBytes(current.usedBytes)}, more than this plan's ${formatBytes(p.storageLimitBytes)}.`;
    }
    return {
      id: p.id,
      name: p.name,
      price: `${formatPrice(p.priceMinor, p.currency)} / ${periodWord(p.billingPeriod)}`,
      priceInput: minorToInput(p.priceMinor),
      storage: storageLabel(p.storageLimitBytes),
      students: studentLimitLabel(p.studentLimit),
      warning,
    };
  });
  const timeZones = TIME_ZONES.map((z) => ({ value: z, label: `${z.replaceAll("_", " ")} (${utcOffsetLabel(z)})` }));
  const defaults = { slug, timezone: settings.defaultTimezone, adminName: r.contactName, adminEmail: r.email };
  const amountDue = r.amountDueMinor !== null && r.currency ? formatPrice(r.amountDueMinor, r.currency) : null;
  const customQuota = r.type === "UPGRADE" && r.school?.storageQuotaOverrideBytes ? formatBytes(r.school.storageQuotaOverrideBytes) : null;
  const shownPlan = r.approvedPlan ?? r.requestedPlan;

  return (
    <>
      <PageHeader
        title={r.schoolName}
        eyebrow={<Crumbs items={[["Requests", "/super-admin/requests"], [requestRef(r.id)]]} />}
        description={`${REQUEST_TYPE_LABEL[r.type]} · received ${formatDateTime(r.createdAt, PLATFORM_TIME_ZONE)}`}
        actions={
          <Badge tone={REQUEST_STATUS_TONE[r.status]} dot>
            {REQUEST_STATUS_LABEL[r.status]}
          </Badge>
        }
      />

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        {/* Review: what to do next */}
        <div className="space-y-6 lg:order-2 lg:col-span-2">
          <Card>
            <CardHeader title={open ? "Review" : "Outcome"} />
            <div className="space-y-5 px-5 py-4">
              {r.status === "PENDING_REVIEW" && (
                <>
                  <ApproveForm requestId={r.id} plans={choices} requestedPlanId={r.requestedPlanId} />
                  <div className="border-t border-zinc-100 pt-4">
                    <RejectForm kind="request" id={r.id} />
                  </div>
                </>
              )}

              {(r.status === "AWAITING_PAYMENT" || r.status === "PAYMENT_SUBMITTED") && r.approvedPlan && (
                <div className="rounded-md border border-zinc-200 bg-zinc-50 px-4 py-3 text-sm">
                  <p className="text-zinc-500">Approved</p>
                  <p className="font-medium text-zinc-950">{r.approvedPlan.name}</p>
                  <p className="text-zinc-600">
                    Amount due: <span className="font-medium text-zinc-950 tabular-nums">{amountDue}</span>
                  </p>
                </div>
              )}

              {r.status !== "PENDING_REVIEW" && pendingPayment && open && (
                <div className="space-y-4">
                  <h3 className="text-sm font-semibold text-zinc-950">Payment to verify</h3>
                  <ActivateForm
                    requestId={r.id}
                    mode="submission"
                    submissionId={pendingPayment.id}
                    newSchool={r.type === "NEW_SCHOOL"}
                    defaults={defaults}
                    timeZones={timeZones}
                    amountDue=""
                    customQuota={customQuota}
                  />
                  <RejectForm kind="payment" id={pendingPayment.id} />
                </div>
              )}

              {r.status === "AWAITING_PAYMENT" && !pendingPayment && r.amountDueMinor === 0 && (
                <div className="space-y-3">
                  <p className="text-sm text-zinc-600">Nothing needs to be paid. Activate when ready.</p>
                  <ActivateForm requestId={r.id} mode="free" newSchool={r.type === "NEW_SCHOOL"} defaults={defaults} timeZones={timeZones} amountDue="0" customQuota={customQuota} />
                </div>
              )}

              {r.status === "AWAITING_PAYMENT" && !pendingPayment && (r.amountDueMinor ?? 0) > 0 && (
                <>
                  <p className="text-sm text-zinc-600">
                    Waiting for the customer to pay and send the payment details{r.type === "NEW_SCHOOL" ? " from their status page" : " from their portal"}.
                  </p>
                  <details className="rounded-md border border-zinc-200">
                    <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium text-zinc-700 hover:text-zinc-950">Payment received another way (e.g. cash)?</summary>
                    <div className="border-t border-zinc-200 px-4 py-4">
                      <ActivateForm
                        requestId={r.id}
                        mode="manual"
                        newSchool={r.type === "NEW_SCHOOL"}
                        defaults={defaults}
                        timeZones={timeZones}
                        amountDue={r.amountDueMinor !== null ? minorToInput(r.amountDueMinor) : ""}
                        customQuota={customQuota}
                      />
                    </div>
                  </details>
                </>
              )}

              {(r.status === "AWAITING_PAYMENT" || r.status === "PAYMENT_SUBMITTED") && (
                <div className="border-t border-zinc-100 pt-4">
                  <RejectForm kind="request" id={r.id} />
                </div>
              )}

              {r.status === "COMPLETED" && (
                <div className="space-y-2 text-sm text-zinc-700">
                  <p>
                    Activated {r.activatedAt && formatDateTime(r.activatedAt, PLATFORM_TIME_ZONE)} on <span className="font-medium text-zinc-950">{r.approvedPlan?.name}</span>.
                  </p>
                  {r.school && (
                    <p>
                      <Link href={`/super-admin/schools/${r.school.id}`} className={linkClass}>
                        Open {r.school.name}
                      </Link>
                    </p>
                  )}
                  {r.type === "NEW_SCHOOL" && r.adminUser && (
                    <p className="text-zinc-600">
                      School Admin: {r.adminUser.email} ·{" "}
                      {r.setupCompletedAt ? `login set up ${formatDateTime(r.setupCompletedAt, PLATFORM_TIME_ZONE)}` : "has not chosen a password yet (status link)"}
                    </p>
                  )}
                </div>
              )}

              {(r.status === "REJECTED" || r.status === "CANCELLED") && <p className="text-sm text-zinc-700">{REQUEST_STATUS_EXPLANATION[r.status]}</p>}

              {r.decisionNote && (
                <p className="whitespace-pre-line border-t border-zinc-100 pt-3 text-sm text-zinc-600">
                  {r.status === "REJECTED" ? "Reason" : "Note"}: {r.decisionNote}
                  {r.reviewedBy && <span className="block text-xs text-zinc-500">by {r.reviewedBy.fullName}</span>}
                </p>
              )}
            </div>
          </Card>

          {current && (
            <Card>
              <CardHeader title="School today" />
              <Rows
                rows={[
                  ["Current plan", current.plan],
                  ["Active students", current.students.toLocaleString("en-US")],
                  ["Storage used", formatBytes(current.usedBytes)],
                  ...(customQuota ? ([["Custom quota", customQuota]] as [string, ReactNode][]) : []),
                ]}
              />
            </Card>
          )}
        </div>

        {/* The request itself */}
        <div className="space-y-6 lg:order-1 lg:col-span-3">
          <Card>
            <CardHeader title="School and contact" />
            <Rows
              rows={[
                ["School name", r.school ? <Link href={`/super-admin/schools/${r.school.id}`} className={linkClass}>{r.schoolName}</Link> : r.schoolName],
                ["City", r.city ?? "—"],
                ["Approx. students", r.expectedStudents?.toLocaleString("en-US") ?? "—"],
                ["Contact person", r.contactName],
                [
                  "Email",
                  <a key="e" href={`mailto:${r.email}`} className={linkClass}>
                    {r.email}
                  </a>,
                ],
                ["Phone / WhatsApp", r.phone],
                ...(r.requestedBy ? ([["Requested by", `${r.requestedBy.fullName} (School Admin)`]] as [string, ReactNode][]) : []),
              ]}
            />
          </Card>

          <Card>
            <CardHeader title={r.approvedPlan ? "Plan" : "Requested plan"} />
            <div className="space-y-1 px-5 py-4 text-sm">
              {r.approvedPlan && r.approvedPlan.id !== r.requestedPlanId && (
                <p className="text-zinc-500">
                  Requested: {r.requestedPlan.name} · approved instead:
                </p>
              )}
              <p className="font-medium text-zinc-950">
                {shownPlan.name} {!shownPlan.isActive && <Badge>Retired</Badge>}
              </p>
              <p className="tabular-nums text-zinc-700">
                {formatPrice(shownPlan.priceMinor, shownPlan.currency)} / {periodWord(shownPlan.billingPeriod)}
                {amountDue && ` · amount due ${amountDue}`}
              </p>
              <p className="text-zinc-600">
                {storageLabel(shownPlan.storageLimitBytes)} · {studentLimitLabel(shownPlan.studentLimit).toLowerCase()}
              </p>
            </div>
          </Card>

          {r.message && (
            <Card>
              <CardHeader title="Message" />
              <p className="whitespace-pre-line px-5 py-4 text-sm leading-relaxed text-zinc-700">{r.message}</p>
            </Card>
          )}

          <Card>
            <CardHeader title="Payments sent" />
            {r.payments.length === 0 ? (
              <p className="px-5 py-4 text-sm text-zinc-500">No payment details sent yet.</p>
            ) : (
              <ul className="divide-y divide-zinc-100 text-sm">
                {r.payments.map((p) => (
                  <li key={p.id} className="space-y-1 px-5 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium tabular-nums text-zinc-950">
                        {formatPrice(p.amountMinor, p.currency)} · {PAYMENT_METHOD_LABEL[p.method]}
                      </span>
                      <Badge tone={SUBMISSION_TONE[p.status]} dot>
                        {SUBMISSION_LABEL[p.status]}
                      </Badge>
                    </div>
                    <p className="text-zinc-600">
                      Reference {p.reference} · paid on {dbToDateOnly(p.paidOn)}
                      {p.payerName && ` · by ${p.payerName}`} · sent {formatDateTime(p.createdAt, PLATFORM_TIME_ZONE)}
                    </p>
                    {p.note && <p className="text-zinc-600">“{p.note}”</p>}
                    {p.proofContentType && (
                      <a href={`/super-admin/requests/${r.id}/proof/${p.id}`} target="_blank" rel="noopener" className={`${linkClass} text-sm`}>
                        View proof ({p.proofContentType === "application/pdf" ? "PDF" : "image"}, {formatBytes(p.proofBytes ?? 0)})
                      </a>
                    )}
                    {p.reviewNote && <p className="text-xs text-zinc-500">Review note: {p.reviewNote}</p>}
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <CardHeader title="Emails for this request" description="Kept in the outbox until an email service is connected." />
            {r.emails.length === 0 ? (
              <p className="px-5 py-4 text-sm text-zinc-500">None.</p>
            ) : (
              <ul className="divide-y divide-zinc-100 text-sm">
                {r.emails.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5">
                    <span className="text-zinc-950">
                      {e.toAddress} <span className="text-zinc-500">· {e.kind}</span>
                    </span>
                    <Badge tone={e.status === "SENT" ? "green" : e.status === "FAILED" ? "red" : "slate"}>{e.status === "QUEUED" ? "Queued" : e.status === "SENT" ? "Sent" : "Failed"}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}
