import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { dateOnlyLabel, isDateOnly, monthLabel, shiftMonth, todayInZone } from "@/lib/dates";
import { dailyByClass, missingOn, monthlyByClass } from "@/lib/reports";
import { percent } from "@/lib/format";
import { PageSkeleton } from "@/components/page-skeleton";
import { Badge, Button, Card, CardHeader, EmptyState, PageHeader, filterBar, inputBase, rowLink, td, th, theadRow } from "@/components/ui";

export const metadata: Metadata = { title: "Reports" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default function ReportsPage(props: PageProps<"/school/reports">) {
  return (
    <>
      <PageHeader title="Attendance reports" description="Daily attendance by class, who is missing today, and monthly class summaries." />
      <Suspense fallback={<PageSkeleton />}>
        <Content {...props} />
      </Suspense>
    </>
  );
}

async function Content({ searchParams }: PageProps<"/school/reports">) {
  const user = await requireSchoolAdmin();
  const sp = await searchParams;
  const tz = user.school.timezone;
  const today = todayInZone(tz);
  const view = one(sp.view) === "monthly" ? "monthly" : "daily";
  const tabCls = (active: boolean) =>
    `-mb-px border-b-2 px-1 pb-2.5 text-sm transition-colors ${active ? "border-zinc-900 font-medium text-zinc-950" : "border-transparent text-zinc-500 hover:text-zinc-950"}`;

  return (
    <div className="space-y-4">
      <nav aria-label="Report" className="flex gap-6 border-b border-zinc-200">
        <Link href="/school/reports" className={tabCls(view === "daily")} aria-current={view === "daily" ? "page" : undefined}>
          Daily
        </Link>
        <Link href="/school/reports?view=monthly" className={tabCls(view === "monthly")} aria-current={view === "monthly" ? "page" : undefined}>
          Monthly by class
        </Link>
        <Link href="/school/attendance" className={tabCls(false)}>
          Monthly register
        </Link>
      </nav>
      {view === "daily" ? (
        <Daily date={isDateOnly(one(sp.date)) && one(sp.date) <= today ? one(sp.date) : today} classParam={one(sp.class)} />
      ) : (
        <Monthly month={/^\d{4}-\d{2}$/.test(one(sp.month)) ? one(sp.month) : today.slice(0, 7)} />
      )}
    </div>
  );
}

async function Daily({ date, classParam }: { date: string; classParam: string }) {
  const user = await requireSchoolAdmin();
  const classId = /^\d{1,9}$/.test(classParam) ? Number(classParam) : null;
  const { byClass, classes, missing } = await schoolDb(user, async (tx) => ({
    byClass: await dailyByClass(tx, user.school.id, date),
    classes: await tx.classGroup.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true } }),
    missing: await missingOn(tx, user.school.id, date, classId),
  }));
  const name = new Map(classes.map((c) => [c.id, c.name]));
  const rows = [...byClass].sort((a, b) => (name.get(a.classGroupId ?? 0) ?? "~").localeCompare(name.get(b.classGroupId ?? 0) ?? "~"));
  const total = rows.reduce((t, r) => ({ active: t.active + r.active, present: t.present + r.present, absent: t.absent + r.absent }), { active: 0, present: 0, absent: 0 });

  return (
    <>
      <Card>
        <form className={filterBar}>
          <label className="text-sm font-medium text-zinc-900">
            Date
            <input type="date" name="date" defaultValue={date} className={`${inputBase} mt-1.5 block w-auto`} />
          </label>
          <Button type="submit" variant="secondary">
            Show
          </Button>
          <span className="pb-2 text-sm text-zinc-500">{dateOnlyLabel(date)}</span>
        </form>
        {rows.length === 0 ? (
          <EmptyState>No active students yet.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className={theadRow}>
                  <th scope="col" className={th}>Class</th>
                  <th scope="col" className={`${th} text-right`}>Students</th>
                  <th scope="col" className={`${th} text-right`}>Present</th>
                  <th scope="col" className={`${th} text-right`}>Absent</th>
                  <th scope="col" className={`${th} text-right`}>Not marked</th>
                  <th scope="col" className={`${th} text-right`}>Present %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {rows.map((r) => (
                  <tr key={r.classGroupId ?? "none"}>
                    <td className={td}>
                      <Link href={`/school/reports?date=${date}&class=${r.classGroupId ?? ""}`} className={rowLink}>
                        {r.classGroupId ? name.get(r.classGroupId) : "No class"}
                      </Link>
                    </td>
                    <td className={`${td} text-right tabular-nums`}>{r.active}</td>
                    <td className={`${td} text-right tabular-nums text-emerald-700`}>{r.present}</td>
                    <td className={`${td} text-right tabular-nums text-red-600`}>{r.absent}</td>
                    <td className={`${td} text-right tabular-nums text-zinc-500`}>{r.active - r.present - r.absent}</td>
                    <td className={`${td} text-right font-medium tabular-nums`}>{percent(r.present, r.active)}%</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-zinc-200 bg-zinc-50 font-medium">
                <tr>
                  <td className={td}>All classes</td>
                  <td className={`${td} text-right tabular-nums`}>{total.active}</td>
                  <td className={`${td} text-right tabular-nums`}>{total.present}</td>
                  <td className={`${td} text-right tabular-nums`}>{total.absent}</td>
                  <td className={`${td} text-right tabular-nums`}>{total.active - total.present - total.absent}</td>
                  <td className={`${td} text-right tabular-nums`}>{percent(total.present, total.active)}%</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader
          title={`Not present ${classId ? `· ${name.get(classId) ?? ""}` : "· all classes"} (${missing.length}${missing.length === 500 ? "+" : ""})`}
          description="Absent or not marked yet. Guardian phone numbers help the office follow up."
          actions={
            classId ? (
              <Link href={`/school/reports?date=${date}`} className="text-sm font-medium text-zinc-600 hover:text-zinc-950">
                All classes
              </Link>
            ) : undefined
          }
        />
        {missing.length === 0 ? (
          <EmptyState>Everyone is present.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className={theadRow}>
                  <th scope="col" className={th}>Student</th>
                  <th scope="col" className={th}>GR No.</th>
                  <th scope="col" className={th}>Class</th>
                  <th scope="col" className={th}>Roll</th>
                  <th scope="col" className={th}>Guardian phone</th>
                  <th scope="col" className={th}>Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {missing.map((m) => (
                  <tr key={m.id}>
                    <td className={td}>
                      <Link href={`/school/students/${m.id}`} className={rowLink}>
                        {m.fullName}
                      </Link>
                    </td>
                    <td className={`${td} tabular-nums text-zinc-700`}>{m.studentCode}</td>
                    <td className={`${td} text-zinc-600`}>{m.className ?? "—"}</td>
                    <td className={`${td} tabular-nums text-zinc-600`}>{m.rollNo ?? "—"}</td>
                    <td className={`${td} tabular-nums text-zinc-600`}>{m.guardianPhone ?? "—"}</td>
                    <td className={td}>{m.status === "ABSENT" ? <Badge tone="red">Absent</Badge> : <Badge>Not marked</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

async function Monthly({ month }: { month: string }) {
  const user = await requireSchoolAdmin();
  const { data, classes } = await schoolDb(user, async (tx) => ({
    data: await monthlyByClass(tx, user.school.id, month),
    classes: await tx.classGroup.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true } }),
  }));
  const name = new Map(classes.map((c) => [c.id, c.name]));
  const rows = [...data.rows].sort((a, b) => (name.get(a.classGroupId ?? 0) ?? "~").localeCompare(name.get(b.classGroupId ?? 0) ?? "~"));
  const rate = (present: number, students: number) => percent(present, students * data.schoolDays);
  const total = rows.reduce((t, r) => ({ students: t.students + r.students, present: t.present + r.present, absent: t.absent + r.absent }), { students: 0, present: 0, absent: 0 });

  return (
    <Card>
      <div className={filterBar}>
        <Link href={`/school/reports?view=monthly&month=${shiftMonth(month, -1)}`} className="inline-flex h-9 items-center rounded-md px-3 text-sm ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50" aria-label="Previous month">
          ←
        </Link>
        <span className="pb-2 text-sm font-medium text-zinc-950">{monthLabel(month)}</span>
        <Link href={`/school/reports?view=monthly&month=${shiftMonth(month, 1)}`} className="inline-flex h-9 items-center rounded-md px-3 text-sm ring-1 ring-inset ring-zinc-300 hover:bg-zinc-50" aria-label="Next month">
          →
        </Link>
        <span className="pb-2 text-sm text-zinc-500">
          {data.schoolDays} school day{data.schoolDays === 1 ? "" : "s"} with attendance
        </span>
      </div>
      {rows.length === 0 ? (
        <EmptyState>No active students yet.</EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className={theadRow}>
                <th scope="col" className={th}>Class</th>
                <th scope="col" className={`${th} text-right`}>Students</th>
                <th scope="col" className={`${th} text-right`}>Present marks</th>
                <th scope="col" className={`${th} text-right`}>Absent marks</th>
                <th scope="col" className={`${th} text-right`}>Attendance rate</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {rows.map((r) => (
                <tr key={r.classGroupId ?? "none"}>
                  <td className={td}>
                    <Link href={`/school/attendance?month=${month}&class=${r.classGroupId ?? "none"}`} className={rowLink}>
                      {r.classGroupId ? name.get(r.classGroupId) : "No class"}
                    </Link>
                  </td>
                  <td className={`${td} text-right tabular-nums`}>{r.students}</td>
                  <td className={`${td} text-right tabular-nums text-emerald-700`}>{r.present}</td>
                  <td className={`${td} text-right tabular-nums text-red-600`}>{r.absent}</td>
                  <td className={`${td} text-right font-medium tabular-nums`}>{rate(r.present, r.students)}%</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="border-t border-zinc-200 bg-zinc-50 font-medium">
              <tr>
                <td className={td}>All classes</td>
                <td className={`${td} text-right tabular-nums`}>{total.students}</td>
                <td className={`${td} text-right tabular-nums`}>{total.present}</td>
                <td className={`${td} text-right tabular-nums`}>{total.absent}</td>
                <td className={`${td} text-right tabular-nums`}>{rate(total.present, total.students)}%</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <p className="border-t border-zinc-100 px-5 py-3 text-xs text-zinc-500">Attendance rate = present marks ÷ (students × school days with attendance).</p>
    </Card>
  );
}
