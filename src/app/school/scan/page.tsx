import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { dateOnlyLabel, todayInZone } from "@/lib/dates";
import { dayCounts } from "@/lib/attendance-store";
import { attendanceBlockedMessage, planAccess } from "@/lib/plan-access";
import { PageSkeleton } from "@/components/page-skeleton";
import { Alert, PageHeader, linkClass } from "@/components/ui";
import { Scanner } from "./scanner";

export const metadata: Metadata = { title: "Scan QR attendance" };

export default function ScanPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Content />
    </Suspense>
  );
}

async function Content() {
  const user = await requireSchoolAdmin();
  const today = todayInZone(user.school.timezone);
  const { count, access } = await schoolDb(user, async (tx) => ({
    count: (await dayCounts(tx, user.school.id, today)).present,
    access: await planAccess(tx, user.school.id),
  }));
  return (
    <>
      <PageHeader title="Scan QR attendance" description={`Attendance for ${dateOnlyLabel(today)}`} />
      {access.active ? (
        <Scanner initialCount={count} schoolTimeZone={user.school.timezone} />
      ) : (
        <Alert tone="error" title="Attendance is paused">
          {attendanceBlockedMessage(access, "admin")}{" "}
          <Link href="/school/plan" className={linkClass}>
            Renew subscription
          </Link>
        </Alert>
      )}
    </>
  );
}
