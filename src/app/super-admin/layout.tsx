import type { Metadata } from "next";
import { Suspense } from "react";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb } from "@/lib/db";
import { getPlatformSettings } from "@/lib/settings";
import { AppShell, UserMenu, UserMenuSkeleton } from "@/components/app-shell";
import { SideNav, SideNavFallback } from "@/components/side-nav";
import { SUPER_ADMIN_NAV } from "./_components/nav";

export async function generateMetadata(): Promise<Metadata> {
  const { platformName } = await getPlatformSettings();
  return { title: { default: platformName, template: `%s · ${platformName}` } };
}

export default function SuperAdminLayout({ children }: LayoutProps<"/super-admin">) {
  return (
    <AppShell
      panelLabel="Super Admin"
      nav={
        <Suspense fallback={<SideNavFallback items={SUPER_ADMIN_NAV} label="Super Admin" />}>
          <Nav />
        </Suspense>
      }
      user={
        <Suspense fallback={<UserMenuSkeleton />}>
          <User />
        </Suspense>
      }
    >
      {children}
    </AppShell>
  );
}

/** Menu with the "new requests / messages" badge. */
async function Nav() {
  const user = await requireSuperAdmin();
  const waiting = await platformDb(user, async (tx) => {
    const [requests, messages] = await Promise.all([
      tx.subscriptionRequest.count({ where: { status: { in: ["PENDING_REVIEW", "PAYMENT_SUBMITTED"] } } }),
      tx.contactMessage.count({ where: { isHandled: false } }),
    ]);
    return requests + messages;
  });
  return <SideNav items={SUPER_ADMIN_NAV} label="Super Admin" badges={{ "/super-admin/requests": waiting }} />;
}

async function User() {
  const user = await requireSuperAdmin();
  return <UserMenu user={{ name: user.fullName, subtitle: "Platform owner", accountHref: "/super-admin/account" }} />;
}
