import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { pageParam, withQuery } from "@/lib/params";
import { monthLabel, shiftMonth, todayInZone, timeInZone } from "@/lib/dates";
import { autoFinalize, dayState, type DayState } from "@/lib/finalize";
import { loadRegister } from "@/lib/register";
import { registerFilters } from "@/lib/register-params";
import { PageSkeleton } from "@/components/page-skeleton";
import { Button, Card, EmptyState, PageHeader, Pagination, subtleLink, buttonClass, inputBase } from "@/components/ui";
import { icons } from "@/components/icons";
import { RegisterGrid } from "./register-grid";

export const metadata: Metadata = { title: "Attendance register" };

const PAGE_SIZE = 100;

export default function AttendancePage({ searchParams }: PageProps<"/school/attendance">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: { searchParams: PageProps<"/school/attendance">["searchParams"] }) {
  const user = await requireSchoolAdmin();
  const sp = await searchParams;
  const today = todayInZone(user.school.timezone);
  const f = registerFilters(sp, today);
  const page = pageParam(sp.page);

  // Close any recent day whose time has come (automatic; see lib/finalize).
  await schoolDb(user, (tx) => autoFinalize(tx, user.school.id, user.school.timezone)).catch((e) => console.error("autoFinalize failed", e));
  const { reg, classes, day } = await schoolDb(
    user,
    async (tx) => ({
      reg: await loadRegister(tx, user.school.id, f, today, { skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
      classes: await tx.classGroup.findMany({ orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true } }),
      day: await dayState(tx, user.school.id, user.school.timezone, today),
    }),
    { timeout: 30_000 },
  );

  const query = { class: f.classParam, q: f.q, inactive: f.includeInactive ? "1" : "" };
  const href = (month: string) => withQuery("/school/attendance", { month, ...query });
  const thisMonth = today.slice(0, 7);
  const markDay = f.month === thisMonth ? today : null;

  return (
    <>
      <PageHeader
        eyebrow={monthLabel(f.month)}
        title="Attendance register"
        description={`${reg.total.toLocaleString("en-US")} student${reg.total === 1 ? "" : "s"}`}
        actions={
          <>
            <a href={withQuery("/school/attendance/export", { month: f.month, ...query })} className={buttonClass("secondary", "transition-transform")} download>
              <icons.download width={16} height={16} /> Download CSV
            </a>
          </>
        }
      />
      <Card className="mb-4 print:hidden">
        <form className="flex flex-wrap items-end gap-3 p-4 sm:px-5">
          <div className="flex items-center gap-1">
            <Link href={href(shiftMonth(f.month, -1))} className={buttonClass("secondary", "px-3")} aria-label="Previous month">←</Link>
            <label htmlFor="month" className="sr-only">Month</label>
            <input id="month" name="month" type="month" defaultValue={f.month} max={thisMonth} className={`${inputBase} w-40`} />
            <Link
              href={href(shiftMonth(f.month, 1))}
              aria-disabled={f.month >= thisMonth}
              className={buttonClass("secondary", `px-3 ${f.month >= thisMonth ? "pointer-events-none opacity-40" : ""}`)}
              aria-label="Next month"
            >
              →
            </Link>
          </div>
          <div>
            <label htmlFor="class" className="sr-only">Class</label>
            <select id="class" name="class" defaultValue={f.classParam} className={`${inputBase} w-auto`}>
              <option value="">All classes</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
              <option value="none">No class</option>
            </select>
          </div>
          <div className="min-w-40 flex-1">
            <label htmlFor="q" className="sr-only">Search</label>
            <input id="q" name="q" type="search" defaultValue={f.q} placeholder="Search name or ID…" className={`${inputBase} block w-full`} />
          </div>
          <label className="flex items-center gap-2 py-2 text-sm text-zinc-700">
            <input type="checkbox" name="inactive" value="1" defaultChecked={f.includeInactive} className="h-4 w-4 rounded border-zinc-300 accent-zinc-900" />
            Include inactive
          </label>
          <Button type="submit" variant="secondary">Show</Button>
          {(f.classParam || f.q || f.includeInactive || f.month !== thisMonth) && (
            <Link href="/school/attendance" className={subtleLink}>Reset</Link>
          )}
        </form>
        {markDay && reg.total > 0 && <DayPanel state={day} tz={user.school.timezone} />}
      </Card>

      <Card className="overflow-hidden">
        {reg.rows.length === 0 ? (
          <EmptyState>
            {f.q || f.classParam ? "No students match these filters." : <>No students yet. <Link href="/school/students/new" className="font-medium text-zinc-950 underline decoration-zinc-300 underline-offset-4 hover:decoration-zinc-950">Add students</Link> first.</>}
          </EmptyState>
        ) : (
          <RegisterGrid key={`${f.month}|${f.classParam}|${f.q}|${f.includeInactive}|${page}`} days={reg.days} rows={reg.rows} dayTotals={reg.dayTotals} schoolDays={reg.schoolDays} />
        )}
        {reg.total > PAGE_SIZE && (
          <Pagination page={page} pageSize={PAGE_SIZE} total={reg.total} noun="students" href={(p) => withQuery("/school/attendance", { month: f.month, ...query, page: p })} />
        )}
      </Card>
    </>
  );
}

/** Today's automatic closing status: when scanning ends and when absents are filled in. No buttons: closing is automatic. */
function DayPanel({ state, tz }: { state: DayState; tz: string }) {
  if (state.kind === "not-school-day") return null;
  const t = (d: Date) => timeInZone(d, tz);
  // closesAt is the first minute AFTER the window: "until 9:00 AM" is shown for a 9:01 close.
  const last = (d: Date) => t(new Date(d.getTime() - 60_000));
  const row = "border-t border-zinc-200 px-5 py-3.5 text-sm";
  const editHint = "To correct a student, turn on Edit mode below.";
  switch (state.kind) {
    case "open":
      return (
        <div className={`${row} text-zinc-600`}>
          Scanning is open until <strong className="font-medium text-zinc-950">{last(state.closesAt)}</strong>. After that, scans are refused and students
          without a mark are marked absent automatically. Offline counter computers have until {last(state.deadline)} to send scans made in time.
        </div>
      );
    case "waiting":
      return (
        <div className={`${row} bg-amber-50/60 text-amber-900`}>
          <p className="font-medium">
            Scanning closed at {last(state.closesAt)}. Waiting for {state.devices.length} offline counter computer{state.devices.length === 1 ? "" : "s"} to send
            {state.devices.length === 1 ? " its" : " their"} scans. Absents are marked automatically when they do, or after {last(state.deadline)} at the latest.
          </p>
          <ul className="mt-1 space-y-0.5 text-xs text-amber-900/80">
            {state.devices.map((d) => (
              <li key={d.id}>
                {d.label}
                {d.user && ` (${d.user})`} · last contact {t(d.lastSeenAt)}
                {d.pendingCount > 0 && ` · ${d.pendingCount} scan${d.pendingCount === 1 ? "" : "s"} waiting`}
              </li>
            ))}
          </ul>
          <Link href="/school/counters" className="mt-1 inline-block text-xs font-medium underline underline-offset-4">
            Manage counter computers
          </Link>
        </div>
      );
    case "ready":
      return (
        <div className={`${row} text-zinc-600`}>
          {state.taken
            ? `Scanning closed at ${last(state.closesAt)}. Students without a mark are being marked absent automatically.`
            : `Scanning closed at ${last(state.closesAt)}. No one was marked present today, so it is treated as a holiday and no one was marked absent. ${editHint}`}
        </div>
      );
    case "finalized":
      return (
        <div className={`${row} text-zinc-600`}>
          Day closed automatically at {t(state.at)}: {state.absent} student{state.absent === 1 ? "" : "s"} marked absent.
          {state.forced &&
            ` ${state.waiting.length ? state.waiting.join(", ") : "Some counter computers"} had not sent ${state.waiting.length === 1 ? "its" : "their"} scans within the 2-hour buffer; scans made in time still turn an absent into present when they arrive.`}{" "}
          {editHint}
        </div>
      );
  }
}
