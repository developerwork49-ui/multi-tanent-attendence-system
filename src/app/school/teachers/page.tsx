import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import type { Prisma } from "@/generated/prisma/client";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { PageSkeleton } from "@/components/page-skeleton";
import { Alert, Badge, Button, ButtonLink, Card, EmptyState, PageHeader, Pagination, filterBar, inputBase, rowLink, subtleLink, tbodyRow, td, th, theadRow } from "@/components/ui";

export const metadata: Metadata = { title: "Teachers" };

const PAGE_SIZE = 50;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

export default function TeachersPage(props: PageProps<"/school/teachers">) {
  return (
    <>
      <PageHeader title="Teachers" description="Teaching staff, their subjects and class-teacher roles." actions={<ButtonLink href="/school/teachers/new">Add teacher</ButtonLink>} />
      <Suspense fallback={<PageSkeleton />}>
        <List {...props} />
      </Suspense>
    </>
  );
}

async function List({ searchParams }: PageProps<"/school/teachers">) {
  const user = await requireSchoolAdmin();
  const sp = await searchParams;
  const q = one(sp.q).trim().slice(0, 100);
  const show = one(sp.show) === "left" ? "left" : one(sp.show) === "all" ? "all" : "active";
  const page = Math.max(1, Number(one(sp.page)) || 1);
  const where: Prisma.TeacherWhereInput = {
    ...(show === "active" ? { isActive: true } : show === "left" ? { isActive: false } : {}),
    ...(q && {
      OR: [
        { fullName: { contains: q, mode: "insensitive" } },
        { employeeCode: { contains: q, mode: "insensitive" } },
        { subjects: { contains: q, mode: "insensitive" } },
        { phone: { contains: q } },
      ],
    }),
  };
  const { total, teachers } = await schoolDb(user, async (tx) => {
    const [total, teachers] = await Promise.all([
      tx.teacher.count({ where }),
      tx.teacher.findMany({
        where,
        orderBy: [{ fullName: "asc" }, { id: "asc" }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        include: { classGroup: { select: { name: true } } },
      }),
    ]);
    return { total, teachers };
  });

  return (
    <div className="space-y-4">
      {one(sp.deleted) === "1" && <Alert tone="success">Teacher deleted.</Alert>}
      <Card>
        <form className={filterBar} role="search">
          <div className="min-w-48 flex-1">
            <label htmlFor="q" className="sr-only">Search</label>
            <input id="q" name="q" type="search" defaultValue={q} placeholder="Search name, staff no., subject or phone…" className={`${inputBase} block w-full`} />
          </div>
          <label htmlFor="show" className="sr-only">Show</label>
          <select id="show" name="show" defaultValue={show} className={`${inputBase} w-auto`}>
            <option value="active">Current staff</option>
            <option value="left">Left</option>
            <option value="all">All</option>
          </select>
          <Button type="submit" variant="secondary">
            Filter
          </Button>
          {(q || show !== "active") && (
            <Link href="/school/teachers" className={subtleLink}>
              Clear
            </Link>
          )}
        </form>
        {teachers.length === 0 ? (
          <EmptyState>{q || show !== "active" ? "No teachers match." : "No teachers yet. Add your first teacher."}</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className={theadRow}>
                  <th scope="col" className={th}>Name</th>
                  <th scope="col" className={th}>Staff no.</th>
                  <th scope="col" className={th}>Subjects</th>
                  <th scope="col" className={th}>Class teacher of</th>
                  <th scope="col" className={th}>Phone</th>
                  <th scope="col" className={th}>Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {teachers.map((t) => (
                  <tr key={t.id} className={tbodyRow}>
                    <td className={td}>
                      <Link href={`/school/teachers/${t.id}`} className={rowLink}>
                        {t.fullName}
                      </Link>
                      {t.qualification && <div className="text-xs text-zinc-500">{t.qualification}</div>}
                    </td>
                    <td className={`${td} tabular-nums text-zinc-700`}>{t.employeeCode ?? "—"}</td>
                    <td className={`${td} text-zinc-600`}>{t.subjects ?? "—"}</td>
                    <td className={`${td} text-zinc-600`}>{t.classGroup?.name ?? "—"}</td>
                    <td className={`${td} tabular-nums text-zinc-600`}>{t.phone ?? "—"}</td>
                    <td className={td}>{t.isActive ? <Badge tone="green" dot>Current</Badge> : <Badge dot>Left</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pagination page={page} pageSize={PAGE_SIZE} total={total} noun="teachers" href={(p) => `/school/teachers?q=${encodeURIComponent(q)}&show=${show}&page=${p}`} />
      </Card>
    </div>
  );
}
