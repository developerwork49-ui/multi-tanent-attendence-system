import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb } from "@/lib/db";
import { toId } from "@/lib/form";
import { PLATFORM_TIME_ZONE } from "@/lib/platform";
import { formatPrice, periodWord, storageLabel, studentLimitLabel } from "@/lib/plans";
import { REQUEST_STATUS_EXPLANATION, REQUEST_STATUS_LABEL, REQUEST_STATUS_TONE, REQUEST_TYPE_LABEL, requestRef } from "@/lib/requests";
import { PageSkeleton } from "@/components/page-skeleton";
import { Badge, Card, CardHeader, Crumbs, PageHeader, formatDateTime } from "@/components/ui";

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

async function Detail({ params }: PageProps<"/super-admin/requests/[id]">) {
  const user = await requireSuperAdmin();
  const id = toId((await params).id);
  if (!id) notFound();
  const r = await platformDb(user, (tx) =>
    tx.subscriptionRequest.findUnique({
      where: { id },
      include: {
        requestedPlan: true,
        approvedPlan: { select: { name: true } },
        reviewedBy: { select: { fullName: true } },
        school: { select: { id: true, name: true } },
        emails: { select: { id: true, kind: true, toAddress: true, status: true, createdAt: true }, orderBy: { id: "asc" } },
      },
    }),
  );
  if (!r) notFound();
  const p = r.requestedPlan;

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

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader title="School and contact" />
            <Rows
              rows={[
                ["School name", r.schoolName],
                ["City", r.city ?? "—"],
                ["Approx. students", r.expectedStudents?.toLocaleString("en-US") ?? "—"],
                ["Contact person", r.contactName],
                [
                  "Email",
                  <a key="e" href={`mailto:${r.email}`} className="underline decoration-zinc-300 underline-offset-4 hover:decoration-zinc-950">
                    {r.email}
                  </a>,
                ],
                ["Phone / WhatsApp", r.phone],
              ]}
            />
          </Card>

          {r.message && (
            <Card>
              <CardHeader title="Message" />
              <p className="whitespace-pre-line px-5 py-4 text-sm leading-relaxed text-zinc-700">{r.message}</p>
            </Card>
          )}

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

        <div className="space-y-6">
          <Card>
            <CardHeader title="Requested plan" />
            <div className="space-y-1 px-5 py-4 text-sm">
              <p className="font-medium text-zinc-950">
                {p.name} {!p.isActive && <Badge>Retired</Badge>}
              </p>
              <p className="tabular-nums text-zinc-700">
                {formatPrice(p.priceMinor, p.currency)} / {periodWord(p.billingPeriod)}
              </p>
              <p className="text-zinc-600">
                {storageLabel(p.storageLimitBytes)} · {studentLimitLabel(p.studentLimit).toLowerCase()}
              </p>
            </div>
          </Card>

          <Card>
            <CardHeader title="Status" />
            <div className="space-y-3 px-5 py-4 text-sm">
              <p className="text-zinc-700">{REQUEST_STATUS_EXPLANATION[r.status]}</p>
              {r.approvedPlan && <p className="text-zinc-600">Approved plan: {r.approvedPlan.name}</p>}
              {r.reviewedAt && (
                <p className="text-zinc-600">
                  Reviewed {formatDateTime(r.reviewedAt, PLATFORM_TIME_ZONE)}
                  {r.reviewedBy && ` by ${r.reviewedBy.fullName}`}
                </p>
              )}
              {r.decisionNote && <p className="whitespace-pre-line text-zinc-600">Note: {r.decisionNote}</p>}
            </div>
          </Card>

          <Card>
            <CardHeader title="Technical" />
            <Rows
              rows={[
                ["Reference", requestRef(r.id)],
                ["Sent from IP", r.ipAddress ?? "—"],
              ]}
            />
          </Card>
        </div>
      </div>
    </>
  );
}
