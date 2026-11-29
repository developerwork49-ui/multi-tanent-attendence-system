import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import type { Prisma } from "@/generated/prisma/client";
import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb } from "@/lib/db";
import { PageSkeleton } from "@/components/page-skeleton";
import { Alert, Badge, Button, ButtonLink, Card, EmptyState, PageHeader, Pagination, StatusBadge, filterBar, rowLink, subtleLink, tbodyRow, td, th, theadRow, inputBase } from "@/components/ui";
import { SubscriptionBadge } from "@/components/billing-ui";
import { isCurrent } from "@/lib/billing";
import { formatBytes } from "@/lib/format";
import { icons } from "@/components/icons";

export const metadata: Metadata = { title: "Schools" };

const PAGE_SIZE = 20;

export default function SchoolsPage({ searchParams }: PageProps<"/super-admin/schools">) {
  return (
    <>
      <PageHeader
        eyebrow="Platform"
        title="Schools"
        actions={
          <ButtonLink href="/super-admin/schools/new">
            <icons.plus width={16} height={16} strokeWidth={2.4} /> New school
          </ButtonLink>
        }
      />
      <Suspense fallback={<PageSkeleton />}>
        <SchoolsList searchParams={searchParams} />
      </Suspense>
    </>
  );
}

function one(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

async function SchoolsList({ searchParams }: { searchParams: PageProps<"/super-admin/schools">["searchParams"] }) {
  const user = await requireSuperAdmin();
  const params = await searchParams;

  const q = one(params.q).trim().slice(0, 100);
  const statusParam = one(params.status);
  const status = statusParam === "ACTIVE" || statusParam === "INACTIVE" ? statusParam : undefined;
  const page = Math.max(1, Math.min(10_000, Number.parseInt(one(params.page), 10) || 1));

  const where: Prisma.SchoolWhereInput = {
    ...(status && { status }),
    ...(q && {
      OR: [
        { name: { contains: q, mode: "insensitive" } },
        { slug: { contains: q, mode: "insensitive" } },
        { contactEmail: { contains: q, mode: "insensitive" } },
      ],
    }),
  };

  const { total, schools } = await platformDb(user, async (tx) => {
    const [total, schools] = await Promise.all([
      tx.school.count({ where }),
      tx.school.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: {
          id: true,
          name: true,
          slug: true,
          status: true,
          timezone: true,
          createdAt: true,
          storageUsedBytes: true,
          storageQuotaOverrideBytes: true,
          subscriptions: {
            where: { status: { in: ["ACTIVE", "TRIAL"] } },
            select: { status: true, startsAt: true, endsAt: true, storageLimitBytes: true, studentLimit: true, plan: { select: { name: true } } },
          },
          _count: { select: { students: { where: { status: "ACTIVE" } }, users: true } },
        },
      }),
    ]);
    // Current plan and the limits that apply right now (custom quota wins for storage).
    return {
      total,
      schools: schools.map((sc) => {
        const sub = sc.subscriptions.find((x) => isCurrent(x)) ?? null;
        const limit = sc.storageQuotaOverrideBytes ?? sub?.storageLimitBytes ?? null;
        return { ...sc, sub, limitBytes: limit === null ? null : Number(limit) };
      }),
    };
  });

  const link = (p: number) => {
    const sp = new URLSearchParams();
    if (q) sp.set("q", q);
    if (status) sp.set("status", status);
    if (p > 1) sp.set("page", String(p));
    const s = sp.toString();
    return `/super-admin/schools${s ? `?${s}` : ""}`;
  };

  const deleted = typeof params.deleted === "string" ? params.deleted.slice(0, 200) : "";

  return (
    <>
    {deleted && (
      <div className="mb-4">
        <Alert tone="success">“{deleted}” and all its data were permanently deleted.</Alert>
      </div>
    )}
    <Card>
      {/* Plain GET form: filters live in the URL, so results can be bookmarked/shared. */}
      <form className={filterBar} role="search">
        <div className="min-w-48 flex-1">
          <label htmlFor="q" className="sr-only">
            Search schools
          </label>
          <input
            id="q"
            name="q"
            type="search"
            defaultValue={q}
            placeholder="Search by name, web name or email…"
            className={`${inputBase} block w-full`}
          />
        </div>
        <div>
          <label htmlFor="status" className="sr-only">
            Status
          </label>
          <select id="status" name="status" defaultValue={status ?? ""} className={`${inputBase} block w-full`}>
            <option value="">All statuses</option>
            <option value="ACTIVE">Active</option>
            <option value="INACTIVE">Inactive</option>
          </select>
        </div>
        <Button type="submit" variant="secondary">
          <icons.search width={16} height={16} /> Filter
        </Button>
        {(q || status) && (
          <Link href="/super-admin/schools" className={subtleLink}>
            Clear
          </Link>
        )}
      </form>

      {schools.length === 0 ? (
        <EmptyState>
          {q || status ? (
            "No schools match these filters."
          ) : (
            <>
              No schools yet.{" "}
              <Link href="/super-admin/schools/new" className="font-semibold text-zinc-900">
                Create the first one
              </Link>
            </>
          )}
        </EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className={theadRow}>
                <th scope="col" className={th}>School</th>
                <th scope="col" className={th}>Subscription</th>
                <th scope="col" className={th}>Storage (used / allowed)</th>
                <th scope="col" className={th}>Students (active / max)</th>
                <th scope="col" className={th}>Account</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {schools.map((s) => (
                <tr key={s.id} className={tbodyRow}>
                  <td className={td}>
                    <div className="flex items-center gap-3">
                      <div className="min-w-0">
                        <Link href={`/super-admin/schools/${s.id}`} className={rowLink}>
                          {s.name}
                        </Link>
                        <div className="text-xs text-zinc-500">{s.slug}</div>
                      </div>
                    </div>
                  </td>
                  <td className={td}>
                    {s.sub ? (
                      <div className="space-y-1">
                        <div className="text-zinc-950">{s.sub.plan.name}</div>
                        <SubscriptionBadge sub={s.sub} />
                      </div>
                    ) : (
                      <Badge tone="red" dot>
                        No plan
                      </Badge>
                    )}
                  </td>
                  <td className={`${td} whitespace-nowrap tabular-nums`}>
                    <div className="text-zinc-950">
                      {formatBytes(s.storageUsedBytes)} <span className="text-zinc-500">/ {s.limitBytes === null ? "—" : formatBytes(s.limitBytes)}</span>
                    </div>
                    {s.limitBytes !== null && (
                      <div className={`text-xs ${Number(s.storageUsedBytes) >= s.limitBytes ? "text-red-600" : "text-zinc-500"}`}>
                        {formatBytes(Math.max(0, s.limitBytes - Number(s.storageUsedBytes)))} left{s.storageQuotaOverrideBytes ? " · custom quota" : ""}
                      </div>
                    )}
                  </td>
                  <td className={`${td} whitespace-nowrap tabular-nums`}>
                    <span className={s.sub?.studentLimit != null && s._count.students >= s.sub.studentLimit ? "font-medium text-red-600" : "text-zinc-950"}>
                      {s._count.students.toLocaleString("en-US")}
                    </span>{" "}
                    <span className="text-zinc-500">/ {s.sub?.studentLimit == null ? "unlimited" : s.sub.studentLimit.toLocaleString("en-US")}</span>
                  </td>
                  <td className={td}>
                    <StatusBadge status={s.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pagination page={page} pageSize={PAGE_SIZE} total={total} href={link} noun="schools" />
    </Card>
    </>
  );
}
