import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { fmtMinute } from "@/lib/attendance-window";
import { PageSkeleton } from "@/components/page-skeleton";
import { Card, CardHeader, PageHeader, linkClass } from "@/components/ui";
import { ProfileForm, ScheduleForm } from "./settings-forms";

export const metadata: Metadata = { title: "School settings" };

export default function SchoolSettingsPage() {
  return (
    <>
      <PageHeader title="School settings" description="Your school's profile and attendance schedule." />
      <Suspense fallback={<PageSkeleton />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  const user = await requireSchoolAdmin();
  const s = await schoolDb(user, (tx) => tx.schoolSettings.findUnique({ where: { schoolId: user.school.id } }));
  return (
    <div className="max-w-3xl space-y-6">
      <ScheduleForm
        initial={{
          start: s?.attendanceStartMinute != null ? fmtMinute(s.attendanceStartMinute) : "",
          end: s?.attendanceEndMinute != null ? fmtMinute(s.attendanceEndMinute) : "",
          grace: String(s?.graceMinutes ?? 30),
          days: s?.workingDays ?? 127,
        }}
      />
      <ProfileForm
        initial={{
          principalName: s?.principalName ?? "",
          phone: s?.phone ?? "",
          email: s?.email ?? "",
          address: s?.address ?? "",
          website: s?.website ?? "",
        }}
      />
      <Card>
        <CardHeader title="Your account" />
        <p className="px-5 py-4 text-sm text-zinc-600">
          Change your password on{" "}
          <Link href="/school/account" className={linkClass}>
            My account
          </Link>
          . School name, web address and time zone are managed by the platform; contact support to change them.
        </p>
      </Card>
    </div>
  );
}
