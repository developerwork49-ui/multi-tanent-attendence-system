import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb } from "@/lib/db";
import { PLATFORM_TIME_ZONE } from "@/lib/platform";
import { requestRef } from "@/lib/requests";
import { PageSkeleton } from "@/components/page-skeleton";
import { ActionButton } from "@/components/action-button";
import { emailDeliveryConfigured } from "@/lib/email";
import { sendWaitingEmails } from "./actions";
import { Alert, Badge, Card, EmptyState, PageHeader, Pagination, formatDateTime } from "@/components/ui";

export const metadata: Metadata = { title: "Emails" };

const PAGE_SIZE = 30;

export default function EmailsPage(props: PageProps<"/super-admin/emails">) {
  return (
    <>
      <PageHeader title="Emails" description="Every email the platform sends to customers and to you, newest first." />
      <Suspense fallback={<PageSkeleton />}>
        <Content {...props} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: PageProps<"/super-admin/emails">) {
  const user = await requireSuperAdmin();
  const page = Math.max(1, Number((await searchParams).page) || 1);
  const { rows, total, queued } = await platformDb(user, async (tx) => {
    const [rows, total, queued] = await Promise.all([
      tx.emailOutbox.findMany({ orderBy: { id: "desc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
      tx.emailOutbox.count(),
      tx.emailOutbox.count({ where: { status: { in: ["QUEUED", "FAILED"] } } }),
    ]);
    return { rows, total, queued };
  });

  return (
    <div className="space-y-4">
      {emailDeliveryConfigured() ? (
        <Alert tone="info" title={`Emails are sent from ${process.env.EMAIL_FROM?.trim() || process.env.SMTP_USER?.trim()}`}>
          Every email is saved here and sent right away. {queued ? `${queued} waiting or failed (retried by the daily job).` : "Nothing waiting."}
          <div className="mt-2">
            <ActionButton action={sendWaitingEmails} fields={{}} label="Send waiting emails now" />
          </div>
        </Alert>
      ) : (
        <Alert tone="info" title="Email sending is not set up yet">
          Emails are kept here instead of being delivered{queued ? ` (${queued} waiting)` : ""}. To send them, add SMTP_USER and SMTP_PASS (a Gmail App Password)
          in Vercel - see docs/deployment.md. Until then you can open a message below and send it yourself.
        </Alert>
      )}
      <Card>
        {rows.length === 0 ? (
          <EmptyState>No emails yet.</EmptyState>
        ) : (
          <ul className="divide-y divide-zinc-100">
            {rows.map((e) => (
              <li key={e.id}>
                <details className="group">
                  <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-1 px-5 py-3 text-sm hover:bg-zinc-50">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-zinc-950">{e.subject}</span>
                      <span className="block truncate text-xs text-zinc-500">
                        To {e.toAddress} · {e.kind}
                      </span>
                    </span>
                    <span className="whitespace-nowrap text-xs tabular-nums text-zinc-500">{formatDateTime(e.createdAt, PLATFORM_TIME_ZONE)}</span>
                    <Badge tone={e.status === "SENT" ? "green" : e.status === "FAILED" ? "red" : "slate"}>
                      {e.status === "QUEUED" ? "Queued" : e.status === "SENT" ? "Sent" : "Failed"}
                    </Badge>
                  </summary>
                  <div className="border-t border-zinc-100 bg-zinc-50 px-5 py-4">
                    <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-zinc-800">{e.body}</pre>
                    {e.requestId && (
                      <Link href={`/super-admin/requests/${e.requestId}`} className="mt-3 inline-block text-sm font-medium text-zinc-600 hover:text-zinc-950">
                        Open request {requestRef(e.requestId)} <span aria-hidden>→</span>
                      </Link>
                    )}
                    {e.lastError && <p className="mt-2 text-xs text-red-600">Last error: {e.lastError}</p>}
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}
        <Pagination page={page} pageSize={PAGE_SIZE} total={total} noun="emails" href={(p) => `/super-admin/emails?page=${p}`} />
      </Card>
    </div>
  );
}
