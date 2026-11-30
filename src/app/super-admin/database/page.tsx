import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb } from "@/lib/db";
import { formatBytes } from "@/lib/format";
import { growth, measureDatabase, snapshotIfStale } from "@/lib/db-monitor";
import { databaseBreakdown, measureAllSchools } from "@/lib/storage";
import { PLATFORM_TIME_ZONE } from "@/lib/platform";
import { PageSkeleton } from "@/components/page-skeleton";
import { ActionButton } from "@/components/action-button";
import { Badge, Card, CardHeader, EmptyState, PageHeader, Stat, StatGrid, formatDateTime, td, th, theadRow } from "@/components/ui";
import { takeSnapshotNow } from "./actions";
import { DbLimitForm } from "./limit-form";

export const metadata: Metadata = { title: "Database" };

export default function DatabasePage() {
  return (
    <>
      <PageHeader
        title="Database"
        description="Real PostgreSQL sizes, measured now, and how fast the database grows. Per-school figures are estimates."
        actions={<ActionButton action={takeSnapshotNow} fields={{}} label="Measure now" />}
      />
      <Suspense fallback={<PageSkeleton />}>
        <Content />
      </Suspense>
    </>
  );
}

const pct = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(part / whole < 0.1 ? 1 : 0)}%` : "—");
const signed = (n: number) => `${n >= 0 ? "+" : "−"}${formatBytes(Math.abs(n))}`;

async function Content() {
  const user = await requireSuperAdmin();
  const data = await platformDb(
    user,
    async (tx) => {
      const m = await measureDatabase(tx);
      await snapshotIfStale(tx, 20, m);
      const settings = await tx.platformSettings.findUnique({ where: { id: 1 }, select: { dbLimitBytes: true } });
      const limit = settings?.dbLimitBytes ? Number(settings.dbLimitBytes) : null;
      const g = await growth(tx, limit, m.databaseBytes);
      const [usage, breakdown, schools] = [await measureAllSchools(tx), await databaseBreakdown(tx), await tx.school.findMany({ select: { id: true, name: true, status: true } })];
      const est = {
        schools: schools
          .map((s) => {
            const u = usage.get(s.id);
            const rows = (t: string) => u?.tables.find((x) => x.name === t)?.rows ?? 0;
            return { schoolId: s.id, name: s.name, status: s.status, students: rows("students"), attendance: rows("attendance_months"), photoBytes: u?.photos ?? 0, bytes: u?.total ?? 0 };
          })
          .sort((a, b) => b.bytes - a.bytes),
        platformBytes: breakdown.platform,
        otherBytes: breakdown.system,
      };
      return { m, limit, g, est };
    },
    { timeout: 60_000 },
  );
  const { m, limit, g, est } = data;
  const used = limit ? m.databaseBytes / limit : null;
  const tz = PLATFORM_TIME_ZONE;
  const rowsTotal = m.tables.reduce((a, t) => a + t.rows, 0);

  return (
    <div className="space-y-6">
      <StatGrid cols="sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Database size" value={formatBytes(m.databaseBytes)} hint={`PostgreSQL ${m.version.split(" ")[0]} · measured ${formatDateTime(m.measuredAt, tz)}`} />
        <Stat
          label="Plan limit"
          value={limit ? `${pct(m.databaseBytes, limit)} used` : "Not set"}
          hint={limit ? `${formatBytes(limit - m.databaseBytes)} left of ${formatBytes(limit)}` : "Enter it below to see the room left"}
          tone={used === null ? "neutral" : used >= 0.9 ? "bad" : used >= 0.75 ? "warning" : "good"}
        />
        <Stat label="Growth per day" value={g.perDay === null ? "—" : signed(g.perDay)} hint={g.perDay === null ? "Needs measurements from 2 days" : `Average over the last ${g.points.length} measurements`} />
        <Stat
          label="Full in"
          value={g.daysLeft === null ? "—" : g.daysLeft > 3650 ? "10+ years" : `${g.daysLeft.toLocaleString("en-US")} days`}
          hint={g.daysLeft === null ? (limit ? "Not growing, or not enough history" : "Set the plan limit") : "At the current pace"}
          tone={g.daysLeft !== null && g.daysLeft < 60 ? "warning" : "neutral"}
        />
      </StatGrid>

      <Card>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-5 py-3.5 text-sm">
          <span className="font-medium text-zinc-950">App database role</span>
          <code className="rounded bg-zinc-100 px-1.5 py-0.5 text-[13px] text-zinc-800">{m.role.name}</code>
          {m.role.ownsTables || m.role.bypassesRls ? (
            <>
              <Badge tone="amber" dot>
                Full rights
              </Badge>
              <span className="text-zinc-600">
                The app connects as the owner of the tables, so a bug could switch the school-separation rules off. Switch it to the limited role (see
                docs/deployment.md).
              </span>
            </>
          ) : (
            <>
              <Badge tone="green" dot>
                Limited
              </Badge>
              <span className="text-zinc-600">The app can only read and change rows; the school-separation rules always apply.</span>
            </>
          )}
        </div>
      </Card>

      <Card>
        <CardHeader title={`Tables (${m.tables.length})`} description={`About ${rowsTotal.toLocaleString("en-US")} rows in total. Sizes include indexes and large values stored separately.`} />
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className={theadRow}>
                <th scope="col" className={th}>Table</th>
                <th scope="col" className={`${th} text-right`}>Rows (approx.)</th>
                <th scope="col" className={`${th} text-right`}>Data</th>
                <th scope="col" className={`${th} text-right`}>Indexes</th>
                <th scope="col" className={`${th} text-right`}>Total</th>
                <th scope="col" className={`${th} text-right`}>Share</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {m.tables.map((t) => (
                <tr key={t.name}>
                  <td className={`${td} font-mono text-[13px] text-zinc-950`}>{t.name}</td>
                  <td className={`${td} text-right tabular-nums text-zinc-600`}>{t.rows.toLocaleString("en-US")}</td>
                  <td className={`${td} text-right tabular-nums text-zinc-600`}>{formatBytes(t.tableBytes)}</td>
                  <td className={`${td} text-right tabular-nums text-zinc-600`}>{formatBytes(t.indexBytes)}</td>
                  <td className={`${td} text-right font-medium tabular-nums text-zinc-950`}>{formatBytes(t.bytes)}</td>
                  <td className={`${td} text-right tabular-nums text-zinc-500`}>{pct(t.bytes, m.databaseBytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-5">
        <Card className="lg:col-span-3">
          <CardHeader
            title="Size per school"
            description="Each school's share of every table's real size (data + indexes + overhead), by its share of the rows; photos by their bytes. The same numbers as the Storage page and the school's Data page."
          />
          {est.schools.length === 0 ? (
            <EmptyState>No schools yet.</EmptyState>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className={theadRow}>
                    <th scope="col" className={th}>School</th>
                    <th scope="col" className={`${th} text-right`}>Students</th>
                    <th scope="col" className={`${th} text-right`}>Attendance rows (student-months)</th>
                    <th scope="col" className={`${th} text-right`}>Photos</th>
                    <th scope="col" className={`${th} text-right`}>Size</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {est.schools.slice(0, 100).map((s) => (
                    <tr key={s.schoolId}>
                      <td className={td}>
                        <Link href={`/super-admin/schools/${s.schoolId}`} className="font-medium text-zinc-950 hover:underline">
                          {s.name}
                        </Link>
                        {s.status !== "ACTIVE" && (
                          <span className="ml-2">
                            <Badge>Inactive</Badge>
                          </span>
                        )}
                      </td>
                      <td className={`${td} text-right tabular-nums text-zinc-600`}>{s.students.toLocaleString("en-US")}</td>
                      <td className={`${td} text-right tabular-nums text-zinc-600`}>{s.attendance.toLocaleString("en-US")}</td>
                      <td className={`${td} text-right tabular-nums text-zinc-600`}>{formatBytes(s.photoBytes)}</td>
                      <td className={`${td} text-right tabular-nums text-zinc-950`}>
                        {formatBytes(s.bytes)} <span className="text-xs text-zinc-500">({pct(s.bytes, m.databaseBytes)})</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="border-t border-zinc-100 px-5 py-3 text-xs text-zinc-500">
            Not linked to a school: {formatBytes(est.platformBytes)} (logins, sessions, plans, platform records). Database files outside the tables (system
            catalog, free space): {formatBytes(est.otherBytes)}. Quota usage per school is on the <Link href="/super-admin/storage" className="underline">Storage</Link> page.
          </p>
        </Card>

        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader title="Growth" description="Measured automatically once a day (and when you press Measure now)." />
            {g.points.length === 0 ? (
              <EmptyState>No measurements yet.</EmptyState>
            ) : (
              <div className="max-h-96 overflow-y-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className={theadRow}>
                      <th scope="col" className={th}>Measured</th>
                      <th scope="col" className={`${th} text-right`}>Size</th>
                      <th scope="col" className={`${th} text-right`}>Change</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {g.points.map((p) => (
                      <tr key={p.takenAt.toISOString()}>
                        <td className={`${td} whitespace-nowrap text-zinc-600`}>{formatDateTime(p.takenAt, tz)}</td>
                        <td className={`${td} text-right tabular-nums text-zinc-950`}>{formatBytes(p.bytes)}</td>
                        <td className={`${td} text-right tabular-nums text-zinc-500`}>{p.change === null ? "—" : signed(p.change)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          <Card>
            <CardHeader title="Plan limit" />
            <div className="p-5">
              <DbLimitForm limitMb={limit ? String(Math.round((limit / 1024 / 1024) * 100) / 100) : ""} />
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
