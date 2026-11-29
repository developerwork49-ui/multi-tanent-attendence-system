import type { Metadata } from "next";
import { Suspense } from "react";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { PageSkeleton } from "@/components/page-skeleton";
import { ActionButton } from "@/components/action-button";
import { Badge, Card, CardHeader, EmptyState, PageHeader, formatDateTime, td, th, theadRow } from "@/components/ui";
import { setCounterActive } from "./actions";
import { AddCounterForm, ResetCounterPassword } from "./counter-forms";

export const metadata: Metadata = { title: "Counter logins" };

export default function CountersPage() {
  return (
    <>
      <PageHeader
        title="Counter logins"
        description="Logins for the attendance counter at reception or the gate. A counter can mark attendance and see the register, but cannot add or change students."
      />
      <Suspense fallback={<PageSkeleton />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  const user = await requireSchoolAdmin();
  const counters = await schoolDb(user, (tx) =>
    tx.user.findMany({ where: { role: "COUNTER" }, orderBy: { createdAt: "asc" }, select: { id: true, fullName: true, email: true, isActive: true, lastLoginAt: true } }),
  );
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title={`Counter logins (${counters.length})`} />
        {counters.length === 0 ? (
          <EmptyState>No counter logins yet. Create one below, then sign in with it on the counter computer.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className={theadRow}>
                  <th scope="col" className={th}>Name</th>
                  <th scope="col" className={th}>Login ID</th>
                  <th scope="col" className={th}>Status</th>
                  <th scope="col" className={th}>Last sign-in</th>
                  <th scope="col" className={th}>Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {counters.map((c) => (
                  <tr key={c.id}>
                    <td className={`${td} font-medium text-zinc-950`}>{c.fullName}</td>
                    <td className={`${td} text-zinc-600`}>{c.email}</td>
                    <td className={td}>{c.isActive ? <Badge tone="green" dot>Active</Badge> : <Badge dot>Disabled</Badge>}</td>
                    <td className={`${td} whitespace-nowrap text-zinc-600`}>{c.lastLoginAt ? formatDateTime(c.lastLoginAt, user.school.timezone) : "Never"}</td>
                    <td className={td}>
                      <div className="flex flex-wrap items-center gap-3">
                        <ResetCounterPassword userId={c.id} />
                        <ActionButton action={setCounterActive} fields={{ userId: c.id, active: String(!c.isActive) }} label={c.isActive ? "Disable" : "Enable"} link confirm={c.isActive ? "Disable and sign out?" : undefined} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card>
        <CardHeader title="Add a counter login" />
        <div className="p-5">
          <AddCounterForm />
        </div>
      </Card>
      <p className="text-xs text-zinc-500">
        On the counter computer, open this website, sign in with the counter login and the attendance counter opens. Install it as an app from the browser
        menu for quick access.
      </p>
    </div>
  );
}
