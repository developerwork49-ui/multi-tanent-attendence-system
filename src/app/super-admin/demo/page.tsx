import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb } from "@/lib/db";
import { DEMO_STUDENT_CHOICES } from "@/lib/demo";
import { PLATFORM_TIME_ZONE } from "@/lib/platform";
import { PageSkeleton } from "@/components/page-skeleton";
import { Card, CardHeader, EmptyState, PageHeader, formatDateTime, td, th, theadRow } from "@/components/ui";
import { CreateDemoForm, RemoveDemoButton } from "./demo-forms";

export const metadata: Metadata = { title: "Demo data" };

export default function DemoPage() {
  return (
    <>
      <PageHeader
        title="Demo data"
        description="A complete sample school for showing the product: classes, students, teachers, a schedule, four weeks of attendance and ready logins. Demo schools are labelled everywhere and can be removed in one step."
      />
      <Suspense fallback={<PageSkeleton />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  const user = await requireSuperAdmin();
  const schools = await platformDb(user, (tx) =>
    tx.school.findMany({
      where: { isDemo: true },
      orderBy: { id: "asc" },
      select: { id: true, name: true, slug: true, updatedAt: true, _count: { select: { students: true, attendance: true, users: true } } },
    }),
  );
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader title="Create a demo school" />
        <div className="p-5">
          <CreateDemoForm choices={DEMO_STUDENT_CHOICES} />
        </div>
      </Card>
      <Card>
        <CardHeader title={`Demo schools (${schools.length})`} actions={<RemoveDemoButton disabled={schools.length === 0} />} />
        {schools.length === 0 ? (
          <EmptyState>No demo schools.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className={theadRow}>
                  <th scope="col" className={th}>School</th>
                  <th scope="col" className={th}>Admin login</th>
                  <th scope="col" className={`${th} text-right`}>Students</th>
                  <th scope="col" className={`${th} text-right`}>Attendance rows</th>
                  <th scope="col" className={th}>Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {schools.map((s) => (
                  <tr key={s.id}>
                    <td className={td}>
                      <Link href={`/super-admin/schools/${s.id}`} className="font-medium text-zinc-950 hover:underline">
                        {s.name}
                      </Link>
                    </td>
                    <td className={`${td} font-mono text-[13px] text-zinc-600`}>admin@{s.slug}.example</td>
                    <td className={`${td} text-right tabular-nums text-zinc-600`}>{s._count.students.toLocaleString("en-US")}</td>
                    <td className={`${td} text-right tabular-nums text-zinc-600`}>{s._count.attendance.toLocaleString("en-US")}</td>
                    <td className={`${td} whitespace-nowrap text-zinc-600`}>{formatDateTime(s.updatedAt, PLATFORM_TIME_ZONE)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <p className="text-xs text-zinc-500">
        Lost a demo password? Open the demo school and reset its School Admin password; the School Admin can reset the counter login. Removing demo data never
        touches real schools.
      </p>
    </div>
  );
}
