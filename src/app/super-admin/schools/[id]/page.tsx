import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb } from "@/lib/db";
import { PLATFORM_TIME_ZONE } from "@/lib/platform";
import { utcOffsetLabel } from "@/lib/timezones";
import { PageSkeleton } from "@/components/page-skeleton";
import { Alert, Card, CardHeader, PageHeader, StatusBadge, formatDate, formatDateTime, ButtonLink } from "@/components/ui";
import { StatusControl } from "./status-control";
import { AddAdminForm, AdminRowActions } from "./admin-controls";
import { formatBytes, formatMoney } from "@/lib/format";
import { countSchoolMarks } from "@/lib/attendance-store";
import { storageStatus } from "@/lib/storage";
import { PAYMENT_METHOD_LABEL, PERIOD_LABEL, isCurrent, minorToInput } from "@/lib/billing";
import { dbToDateOnly, todayInZone } from "@/lib/dates";
import { SubscriptionBadge, StorageMeter } from "@/components/billing-ui";
import { DeleteSchool } from "../_components/delete-school";
import { ActionButton } from "@/components/action-button";
import { AssignPlanForm, RecordPaymentForm } from "./billing-forms";
import { cancelSubscription, extendSubscription } from "../../billing/actions";

export const metadata: Metadata = { title: "School" };

export default function SchoolDetailPage(props: PageProps<"/super-admin/schools/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SchoolDetail {...props} />
    </Suspense>
  );
}

async function SchoolDetail({ params, searchParams }: PageProps<"/super-admin/schools/[id]">) {
  const user = await requireSuperAdmin();
  const { id } = await params;
  const sp = await searchParams;
  const created = sp.created === "1";
  const saved = sp.saved === "1";

  const schoolId = /^\d{1,9}$/.test(id) ? Number(id) : NaN;
  if (!Number.isSafeInteger(schoolId)) notFound();

  const data = await platformDb(user, async (tx) => {
    const school = await tx.school.findUnique({
      where: { id: schoolId },
      include: {
        users: {
          orderBy: { createdAt: "asc" },
          select: { id: true, fullName: true, email: true, isActive: true, lastLoginAt: true, createdAt: true },
        },
        _count: { select: { students: { where: { status: "ACTIVE" } }, classGroups: true } },
        subscriptions: {
          orderBy: [{ startsAt: "desc" }, { id: "desc" }],
          take: 6,
          include: { plan: { select: { name: true, billingPeriod: true } } },
        },
        payments: { orderBy: [{ paidOn: "desc" }, { id: "desc" }], take: 10 },
      },
    });
    if (!school) return null;
    const [plans, storage, counts] = await Promise.all([
      tx.plan.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { priceMinor: "asc" }] }),
      storageStatus(tx, school.id),
      Promise.all([
        tx.student.count({ where: { schoolId: school.id } }),
        countSchoolMarks(tx, school.id),
        tx.classGroup.count({ where: { schoolId: school.id } }),
        tx.user.count({ where: { schoolId: school.id } }),
        tx.subscription.count({ where: { schoolId: school.id } }),
        tx.payment.count({ where: { schoolId: school.id } }),
      ]).then(([students, attendance, classes, logins, subscriptions, payments]) => ({ students, attendance, classes, logins, subscriptions, payments })),
    ]);
    return { school, plans, storage, counts };
  });
  if (!data) notFound();
  const { school, plans, storage, counts } = data;
  const current = school.subscriptions.find((s) => s.status === "ACTIVE" || s.status === "TRIAL");
  const today = todayInZone(school.timezone);

  const details: [string, string][] = [
    ["Web name", school.slug],
    ["Time zone", `${school.timezone} (${utcOffsetLabel(school.timezone)})`],
    ["Contact email", school.contactEmail ?? "—"],
    ["Contact phone", school.contactPhone ?? "—"],
    ["Address", school.address ?? "—"],
    ["Custom storage quota", school.storageQuotaOverrideBytes ? formatBytes(school.storageQuotaOverrideBytes) : "None (uses plan limit)"],
    ["Added", formatDateTime(school.createdAt, PLATFORM_TIME_ZONE)],
  ];

  return (
    <>
      <PageHeader
        title={school.name}
        description={
          <>
            <Link href="/super-admin/schools" className="text-zinc-500 transition-colors hover:text-zinc-950">
              Schools
            </Link>{" "}
            / {school.name}
          </>
        }
        actions={
          <>
            <StatusBadge status={school.status} />
            <ButtonLink href={`/super-admin/schools/${school.id}/edit`} variant="secondary">
              Edit details
            </ButtonLink>
          </>
        }
      />
      {saved && (
        <div className="mb-6">
          <Alert tone="success">Changes saved.</Alert>
        </div>
      )}

      {created && (
        <div className="mb-6">
          <Alert tone="success">
            School created{school.users.length > 0 ? " together with its first School Admin login" : ""}.
          </Alert>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader title="Details" />
            <dl className="divide-y divide-zinc-100">
              {details.map(([label, value]) => (
                <div key={label} className="grid grid-cols-3 gap-4 px-5 py-3 text-sm">
                  <dt className="text-zinc-500">{label}</dt>
                  <dd className="col-span-2 break-words text-zinc-900">{value}</dd>
                </div>
              ))}
            </dl>
          </Card>

          <Card>
            <CardHeader title={`School Admins (${school.users.length})`} />
            {school.users.length === 0 ? (
              <p className="px-5 py-6 text-sm text-zinc-500">No admin logins yet. Add one below.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-zinc-200 bg-zinc-50 text-xs text-zinc-500">
                    <tr>
                      <th scope="col" className="px-5 py-2 font-medium">Name</th>
                      <th scope="col" className="px-3 py-2 font-medium">Email</th>
                      <th scope="col" className="px-3 py-2 font-medium">Status</th>
                      <th scope="col" className="px-3 py-2 font-medium">Last sign-in</th>
                      <th scope="col" className="px-5 py-2 font-medium">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {school.users.map((u) => (
                      <tr key={u.id}>
                        <td className="px-5 py-3 font-medium text-zinc-900">{u.fullName}</td>
                        <td className="px-3 py-3 text-zinc-600">{u.email}</td>
                        <td className="px-3 py-3">
                          {u.isActive ? (
                            <span className="text-emerald-700">Active</span>
                          ) : (
                            <span className="text-zinc-500">Disabled</span>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-3 text-zinc-600">
                          {u.lastLoginAt ? formatDateTime(u.lastLoginAt, PLATFORM_TIME_ZONE) : "Never"}
                        </td>
                        <td className="px-5 py-3">
                          <AdminRowActions userId={u.id} email={u.email} isActive={u.isActive} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="border-t border-zinc-100 p-5">
              <AddAdminForm schoolId={school.id} />
            </div>
          </Card>
        </div>

        <div className="space-y-6">
          <Card>
            <CardHeader title="At a glance" />
            <dl className="grid grid-cols-2 gap-4 p-5">
              <div>
                <dt className="text-xs font-medium text-zinc-500">Students</dt>
                <dd className="mt-1 text-3xl font-semibold tracking-tight tabular-nums text-zinc-900">{school._count.students.toLocaleString("en-US")}</dd>
                <dd className="mt-0.5 text-xs text-zinc-500">
                  active · {current?.studentLimit == null ? "no limit" : `of ${current.studentLimit.toLocaleString("en-US")} allowed`}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-zinc-500">Classes</dt>
                <dd className="mt-1 text-3xl font-semibold tracking-tight tabular-nums text-zinc-900">{school._count.classGroups}</dd>
              </div>
              <div className="col-span-2">
                <dt className="mb-2 text-xs font-medium text-zinc-500">Storage used</dt>
                <dd>
                  {storage.quota.limit === null ? (
                    <span className="text-sm text-zinc-700">{formatBytes(storage.total)} used · no plan or custom quota</span>
                  ) : (
                    <StorageMeter status={storage} />
                  )}
                </dd>
              </div>
            </dl>
          </Card>

          <Card>
            <CardHeader title="Subscription" />
            <div className="space-y-4 p-5">
              {current ? (
                <dl className="space-y-1 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <dt className="sr-only">Plan</dt>
                    <dd className="font-medium text-zinc-900">{current.plan.name}</dd>
                    <SubscriptionBadge sub={current} />
                  </div>
                  <dd className="text-zinc-600">
                    {formatMoney(current.priceMinor, current.currency)} / {PERIOD_LABEL[current.plan.billingPeriod].toLowerCase()} ·{" "}
                    {formatBytes(current.storageLimitBytes)} · {current.studentLimit === null ? "unlimited" : current.studentLimit.toLocaleString("en-US")} students
                  </dd>
                  <dd className="text-zinc-600">
                    {formatDate(current.startsAt, school.timezone)} → {formatDate(current.endsAt, school.timezone)}
                  </dd>
                </dl>
              ) : (
                <p className="text-sm text-zinc-600">
                  No current subscription.{" "}
                  {school.storageQuotaOverrideBytes ? "The custom quota applies." : "The school cannot add students until it has a plan or a custom quota."}
                </p>
              )}
              <AssignPlanForm
                schoolId={school.id}
                today={today}
                hasCurrent={!!current}
                plans={plans.map((p) => ({
                  id: p.id,
                  label: `${p.name} — ${formatBytes(p.storageLimitBytes)}, ${p.studentLimit === null ? "unlimited" : p.studentLimit.toLocaleString("en-US")} students, ${formatMoney(p.priceMinor, p.currency)} / ${PERIOD_LABEL[p.billingPeriod].toLowerCase()}`,
                }))}
              />
              {current && (
                <div className="flex flex-wrap gap-2 border-t border-zinc-100 pt-3">
                  <ActionButton action={extendSubscription} fields={{ schoolId: school.id }} label="Extend one period" confirm="Extend without recording a payment?" />
                  <ActionButton action={cancelSubscription} fields={{ schoolId: school.id }} label="End subscription" variant="danger" confirm="End it now?" />
                </div>
              )}
              {school.subscriptions.filter((s) => s !== current).length > 0 && (
                <details className="border-t border-zinc-100 pt-3 text-sm">
                  <summary className="cursor-pointer text-zinc-600">Earlier subscriptions</summary>
                  <ul className="mt-2 space-y-1.5">
                    {school.subscriptions
                      .filter((s) => s !== current)
                      .map((s) => (
                        <li key={s.id} className="flex flex-wrap items-center gap-2 text-zinc-600">
                          {s.plan.name} · {formatDate(s.startsAt, school.timezone)} → {formatDate(s.endsAt, school.timezone)}
                          <SubscriptionBadge sub={s} />
                        </li>
                      ))}
                  </ul>
                </details>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader title="Payments" actions={<Link href={`/super-admin/payments?school=${school.id}`} className="text-sm font-medium text-zinc-600 transition-colors hover:text-zinc-950">All</Link>} />
            <div className="space-y-4 p-5">
              {school.payments.length === 0 ? (
                <p className="text-sm text-zinc-500">No payments recorded yet.</p>
              ) : (
                <ul className="divide-y divide-zinc-100 text-sm">
                  {school.payments.map((p) => (
                    <li key={p.id} className="flex items-baseline justify-between gap-3 py-2">
                      <div>
                        <div className="font-medium tabular-nums text-zinc-900">{formatMoney(p.amountMinor, p.currency)}</div>
                        <div className="text-xs text-zinc-500">
                          {PAYMENT_METHOD_LABEL[p.method]}
                          {p.reference && ` · ${p.reference}`}
                        </div>
                      </div>
                      <span className="whitespace-nowrap text-xs text-zinc-500">{dbToDateOnly(p.paidOn)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <RecordPaymentForm
                schoolId={school.id}
                today={today}
                hasCurrent={!!current && isCurrent(current)}
                currency={current?.currency ?? "PKR"}
                amount={current ? minorToInput(current.priceMinor) : ""}
              />
            </div>
          </Card>

          <Card>
            <CardHeader title="Account status" />
            <div className="space-y-3 p-5">
              <p className="text-sm text-zinc-600">
                {school.status === "ACTIVE"
                  ? "This school's admins can sign in and use the system."
                  : "This school is inactive. Its admins cannot sign in. All data is kept."}
              </p>
              <StatusControl schoolId={school.id} status={school.status} adminCount={school.users.length} />
            </div>
          </Card>
        </div>
      </div>

      <div className="mt-8">
        <DeleteSchool schoolId={school.id} name={school.name} counts={counts} />
      </div>
    </>
  );
}
