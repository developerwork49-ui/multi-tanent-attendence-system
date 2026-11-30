import type { Metadata } from "next";
import { Suspense } from "react";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { formatBytes } from "@/lib/format";
import { saveUsage, storageStatus } from "@/lib/storage";
import { PageSkeleton } from "@/components/page-skeleton";
import { StorageMeter } from "@/components/billing-ui";
import { Card, CardHeader, PageHeader, Stat, StatGrid, formatDateTime, td, th, theadRow } from "@/components/ui";

export const metadata: Metadata = { title: "Data" };

/** Plain names for the database tables a school's data lives in. */
const LABEL: Record<string, string> = {
  students: "Students",
  attendance_months: "Attendance (one row per student per month)",
  student_photos: "Student photos",
  scan_events: "Counter scan log",
  counter_devices: "Counter computers",
  attendance_days: "Closed days",
  class_groups: "Classes",
  users: "Logins",
  audit_logs: "Activity log",
  school_settings: "School settings",
  subscriptions: "Subscriptions",
  payments: "Payments",
  payment_submissions: "Payment proofs",
  subscription_requests: "Plan requests",
  notifications: "Messages",
  notification_reads: "Read messages",
};

export default function DataPage() {
  return (
    <>
      <PageHeader title="Data" description="How much space your school's data really takes in the database, measured live: rows, indexes and overhead." />
      <Suspense fallback={<PageSkeleton />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  const user = await requireSchoolAdmin();
  const status = await schoolDb(user, (tx) => storageStatus(tx, user.school.id), { timeout: 30_000 });
  // Keep the Super Admin's view in step with what the school sees.
  await saveUsage(user.school.id, status.total);
  const measured = new Date();
  const share = (n: number) => (status.total ? `${((n / status.total) * 100).toFixed(1)}%` : "—");
  const areas = [
    { label: "Students", bytes: status.students },
    { label: "Attendance (marks, closed days, counter scan log)", bytes: status.attendance },
    { label: "Photos", bytes: status.photos },
    { label: "Everything else (classes, logins, activity log, billing, messages)", bytes: status.other },
  ];

  return (
    <div className="space-y-6">
      <Card>
        <div className="p-5">
          {status.quota.limit === null ? (
            <p className="text-sm text-zinc-600">
              <span className="text-lg font-semibold text-zinc-950">{formatBytes(status.total)}</span> used · no storage plan yet.
            </p>
          ) : (
            <StorageMeter status={status} />
          )}
        </div>
      </Card>

      <StatGrid cols="grid-cols-2 lg:grid-cols-4">
        <Stat label="Total" value={formatBytes(status.total)} hint={`Measured ${formatDateTime(measured, user.school.timezone)}`} />
        <Stat label="Data" value={formatBytes(status.data)} hint={`The rows themselves · ${share(status.data)}`} />
        <Stat label="Indexes" value={formatBytes(status.indexes)} hint={`Make searching fast · ${share(status.indexes)}`} />
        <Stat label="Overhead" value={formatBytes(status.overhead)} hint={`Photos and other large values, free-space maps · ${share(status.overhead)}`} />
      </StatGrid>

      <Card>
        <CardHeader title="By area" />
        <table className="w-full text-sm">
          <tbody className="divide-y divide-zinc-100">
            {areas.map((a) => (
              <tr key={a.label}>
                <td className={`${td} text-zinc-950`}>{a.label}</td>
                <td className={`${td} text-right font-medium tabular-nums text-zinc-950`}>{formatBytes(a.bytes)}</td>
                <td className={`${td} w-24 text-right tabular-nums text-zinc-500`}>{share(a.bytes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <Card>
        <CardHeader title="By table" description="Your part of each database table: rows, indexes and overhead, as reported by PostgreSQL." />
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className={theadRow}>
                <th scope="col" className={th}>What</th>
                <th scope="col" className={`${th} text-right`}>Rows</th>
                <th scope="col" className={`${th} text-right`}>Data</th>
                <th scope="col" className={`${th} text-right`}>Indexes</th>
                <th scope="col" className={`${th} text-right`}>Overhead</th>
                <th scope="col" className={`${th} text-right`}>Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {status.tables
                .filter((t) => t.rows > 0)
                .map((t) => (
                  <tr key={t.name}>
                    <td className={`${td} text-zinc-950`}>{LABEL[t.name] ?? t.name}</td>
                    <td className={`${td} text-right tabular-nums text-zinc-600`}>{t.rows.toLocaleString("en-US")}</td>
                    <td className={`${td} text-right tabular-nums text-zinc-600`}>{formatBytes(t.data)}</td>
                    <td className={`${td} text-right tabular-nums text-zinc-600`}>{formatBytes(t.indexes)}</td>
                    <td className={`${td} text-right tabular-nums text-zinc-600`}>{formatBytes(t.overhead)}</td>
                    <td className={`${td} text-right font-medium tabular-nums text-zinc-950`}>{formatBytes(t.total)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        <p className="border-t border-zinc-100 px-5 py-3 text-xs text-zinc-500">
          PostgreSQL measures whole tables. Your school&apos;s part of a table is its share of the rows (photos: their exact size). Taking attendance never
          counts against a full quota.
        </p>
      </Card>
    </div>
  );
}
