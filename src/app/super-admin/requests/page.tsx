import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import type { Prisma, RequestStatus } from "@/generated/prisma/client";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb } from "@/lib/db";
import { PLATFORM_TIME_ZONE } from "@/lib/platform";
import { REQUEST_STATUS_LABEL, REQUEST_STATUS_TONE, REQUEST_TYPE_LABEL, requestRef } from "@/lib/requests";
import { PageSkeleton } from "@/components/page-skeleton";
import { ActionButton } from "@/components/action-button";
import { Badge, Button, Card, EmptyState, PageHeader, Pagination, filterBar, formatDateTime, inputBase, rowLink, td, th, theadRow, tbodyRow } from "@/components/ui";
import { setMessageHandled } from "./actions";

export const metadata: Metadata = { title: "Requests" };

const PAGE_SIZE = 25;

const FILTERS = {
  open: "Open (needs action)",
  PENDING_REVIEW: REQUEST_STATUS_LABEL.PENDING_REVIEW,
  AWAITING_PAYMENT: REQUEST_STATUS_LABEL.AWAITING_PAYMENT,
  PAYMENT_SUBMITTED: REQUEST_STATUS_LABEL.PAYMENT_SUBMITTED,
  COMPLETED: REQUEST_STATUS_LABEL.COMPLETED,
  REJECTED: REQUEST_STATUS_LABEL.REJECTED,
  all: "All requests",
} as const;
type Filter = keyof typeof FILTERS;
const OPEN: RequestStatus[] = ["PENDING_REVIEW", "AWAITING_PAYMENT", "PAYMENT_SUBMITTED"];

export default function RequestsPage(props: PageProps<"/super-admin/requests">) {
  return (
    <>
      <PageHeader title="Requests" description="Plan requests from new schools, and messages sent through the website's contact form." />
      <Suspense fallback={<PageSkeleton />}>
        <Content {...props} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: PageProps<"/super-admin/requests">) {
  const user = await requireSuperAdmin();
  const sp = await searchParams;
  const tab = sp.tab === "messages" ? "messages" : "requests";
  const page = Math.max(1, Number(sp.page) || 1);
  const show: Filter = typeof sp.show === "string" && sp.show in FILTERS ? (sp.show as Filter) : "open";

  const counts = await platformDb(user, async (tx) => {
    const [open, newMessages] = await Promise.all([
      tx.subscriptionRequest.count({ where: { status: { in: OPEN } } }),
      tx.contactMessage.count({ where: { isHandled: false } }),
    ]);
    return { open, newMessages };
  });

  const tabCls = (active: boolean) =>
    `-mb-px border-b-2 px-1 pb-2.5 text-sm transition-colors ${active ? "border-zinc-900 font-medium text-zinc-950" : "border-transparent text-zinc-500 hover:text-zinc-950"}`;

  return (
    <div className="space-y-4">
      <nav aria-label="Request type" className="flex gap-6 border-b border-zinc-200">
        <Link href="/super-admin/requests" className={tabCls(tab === "requests")} aria-current={tab === "requests" ? "page" : undefined}>
          School requests <span className="tabular-nums text-zinc-400">{counts.open}</span>
        </Link>
        <Link href="/super-admin/requests?tab=messages" className={tabCls(tab === "messages")} aria-current={tab === "messages" ? "page" : undefined}>
          Contact messages <span className="tabular-nums text-zinc-400">{counts.newMessages}</span>
        </Link>
      </nav>
      {tab === "requests" ? <RequestList show={show} page={page} /> : <MessageList page={page} />}
    </div>
  );
}

async function RequestList({ show, page }: { show: Filter; page: number }) {
  const user = await requireSuperAdmin();
  const where: Prisma.SubscriptionRequestWhereInput =
    show === "all" ? {} : show === "open" ? { status: { in: OPEN } } : { status: show };
  const { rows, total } = await platformDb(user, async (tx) => {
    const [rows, total] = await Promise.all([
      tx.subscriptionRequest.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: {
          id: true,
          type: true,
          status: true,
          schoolName: true,
          contactName: true,
          email: true,
          phone: true,
          city: true,
          createdAt: true,
          requestedPlan: { select: { name: true } },
        },
      }),
      tx.subscriptionRequest.count({ where }),
    ]);
    return { rows, total };
  });

  return (
    <Card>
      <form className={filterBar}>
        <label htmlFor="show" className="sr-only">Show</label>
        <select id="show" name="show" defaultValue={show} className={`${inputBase} w-auto`}>
          {Object.entries(FILTERS).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <Button type="submit" variant="secondary">
          Show
        </Button>
      </form>
      {rows.length === 0 ? (
        <EmptyState>{show === "open" ? "No requests need your attention." : "No requests match."}</EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className={theadRow}>
                <th scope="col" className={th}>School</th>
                <th scope="col" className={th}>Contact</th>
                <th scope="col" className={th}>Requested plan</th>
                <th scope="col" className={th}>Received</th>
                <th scope="col" className={th}>Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {rows.map((r) => (
                <tr key={r.id} className={tbodyRow}>
                  <td className={td}>
                    <Link href={`/super-admin/requests/${r.id}`} className={rowLink}>
                      {r.schoolName}
                    </Link>
                    <div className="text-xs tabular-nums text-zinc-500">
                      {requestRef(r.id)} · {REQUEST_TYPE_LABEL[r.type]}
                      {r.city && ` · ${r.city}`}
                    </div>
                  </td>
                  <td className={td}>
                    <div className="text-zinc-950">{r.contactName}</div>
                    <div className="text-xs text-zinc-500">
                      {r.email} · {r.phone}
                    </div>
                  </td>
                  <td className={`${td} text-zinc-700`}>{r.requestedPlan.name}</td>
                  <td className={`${td} whitespace-nowrap tabular-nums text-zinc-600`}>{formatDateTime(r.createdAt, PLATFORM_TIME_ZONE)}</td>
                  <td className={td}>
                    <Badge tone={REQUEST_STATUS_TONE[r.status]} dot>
                      {REQUEST_STATUS_LABEL[r.status]}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} noun="requests" href={(p) => `/super-admin/requests?show=${show}&page=${p}`} />
    </Card>
  );
}

async function MessageList({ page }: { page: number }) {
  const user = await requireSuperAdmin();
  const { rows, total } = await platformDb(user, async (tx) => {
    const [rows, total] = await Promise.all([
      tx.contactMessage.findMany({
        orderBy: [{ isHandled: "asc" }, { createdAt: "desc" }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
      }),
      tx.contactMessage.count(),
    ]);
    return { rows, total };
  });

  return (
    <Card>
      {rows.length === 0 ? (
        <EmptyState>No messages yet.</EmptyState>
      ) : (
        <ul className="divide-y divide-zinc-100">
          {rows.map((m) => (
            <li key={m.id} className={`px-5 py-4 ${m.isHandled ? "bg-zinc-50/60" : ""}`}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-zinc-950">
                    {m.name}
                    {m.schoolName && <span className="font-normal text-zinc-500"> · {m.schoolName}</span>}
                  </p>
                  <p className="text-xs text-zinc-500">
                    <a href={`mailto:${m.email}`} className="hover:text-zinc-950">
                      {m.email}
                    </a>
                    {m.phone && ` · ${m.phone}`} · {formatDateTime(m.createdAt, PLATFORM_TIME_ZONE)}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  {m.isHandled ? <Badge>Handled</Badge> : <Badge tone="amber" dot>New</Badge>}
                  <ActionButton
                    action={setMessageHandled}
                    fields={{ messageId: m.id, handled: String(!m.isHandled) }}
                    label={m.isHandled ? "Mark as new" : "Mark handled"}
                    link
                  />
                </div>
              </div>
              <p className="mt-2 max-w-3xl whitespace-pre-line text-sm leading-relaxed text-zinc-700">{m.message}</p>
            </li>
          ))}
        </ul>
      )}
      <Pagination page={page} pageSize={PAGE_SIZE} total={total} noun="messages" href={(p) => `/super-admin/requests?tab=messages&page=${p}`} />
    </Card>
  );
}
