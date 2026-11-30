import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { planAccess } from "@/lib/plan-access";
import { formatDate, linkClass } from "@/components/ui";
import { unreadCount } from "@/lib/notifications";
import { getPlatformSettings } from "@/lib/settings";
import { AppShell, UserMenu, UserMenuSkeleton } from "@/components/app-shell";
import { SideNav, SideNavFallback } from "@/components/side-nav";
import { SCHOOL_NAV } from "./_components/nav";

export async function generateMetadata(): Promise<Metadata> {
  const { platformName } = await getPlatformSettings();
  return { title: { default: platformName, template: `%s · ${platformName}` } };
}

export default function SchoolLayout({ children }: LayoutProps<"/school">) {
  return (
    <AppShell
      panelLabel="School Admin"
      nav={
        <Suspense fallback={<SideNavFallback items={SCHOOL_NAV} label="School" />}>
          <Nav />
        </Suspense>
      }
      user={
        <Suspense fallback={<UserMenuSkeleton />}>
          <User />
        </Suspense>
      }
    >
      <Suspense fallback={null}>
        <PlanBanner />
      </Suspense>
      {children}
    </AppShell>
  );
}

/** Menu with the unread-notifications badge. */
async function Nav() {
  const user = await requireSchoolAdmin();
  const unread = await unreadCount(user);
  return <SideNav items={SCHOOL_NAV} label="School" badges={{ "/school/notifications": unread }} />;
}

async function User() {
  const user = await requireSchoolAdmin();
  return <UserMenu user={{ name: user.fullName, subtitle: user.school.name, accountHref: "/school/account" }} />;
}

/** On every page while the subscription is not active: what is paused and how to fix it. */
async function PlanBanner() {
  const user = await requireSchoolAdmin();
  const access = await schoolDb(user, (tx) => planAccess(tx, user.school.id));
  if (access.active) return null;
  return (
    <div role="alert" className="mb-6 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
      <span className="font-semibold">
        {access.lastEndedAt ? `Your subscription expired on ${formatDate(access.lastEndedAt, user.school.timezone)}.` : "Your school has no active subscription."}
      </span>{" "}
      Attendance and adding students are paused; everything else, including your data and downloads, stays available.{" "}
      <Link href="/school/plan" className={linkClass}>
        Renew subscription
      </Link>
    </div>
  );
}
