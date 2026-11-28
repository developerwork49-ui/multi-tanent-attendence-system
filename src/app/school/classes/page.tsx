import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { PageSkeleton } from "@/components/page-skeleton";
import { ActionButton } from "@/components/action-button";
import { Badge, Card, CardHeader, EmptyState, PageHeader, rowLink, td, th, theadRow } from "@/components/ui";
import { AddClassForm, EditClassRow } from "./class-forms";
import { deleteClass, setClassActive } from "./actions";

export const metadata: Metadata = { title: "Classes" };

export default function ClassesPage() {
  return (
    <>
      <PageHeader title="Classes" description="Classes and their sections, used to group students in the register, on cards and in reports." />
      <Suspense fallback={<PageSkeleton />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  const user = await requireSchoolAdmin();
  const { classes, allCounts, teachers } = await schoolDb(user, async (tx) => {
    const [classes, allCounts, teachers] = await Promise.all([
      tx.classGroup.findMany({
        orderBy: [{ isActive: "desc" }, { sortOrder: "asc" }, { grade: "asc" }, { section: "asc" }],
        include: { _count: { select: { students: { where: { status: "ACTIVE" } } } } },
      }),
      tx.student.groupBy({ by: ["classGroupId"], _count: { _all: true } }),
      tx.teacher.findMany({ where: { isActive: true, classGroupId: { not: null } }, select: { id: true, fullName: true, classGroupId: true } }),
    ]);
    return { classes, allCounts, teachers };
  });
  const anyStudents = (id: number) => (allCounts.find((c) => c.classGroupId === id)?._count._all ?? 0) > 0;
  const grades = [...new Set(classes.map((c) => c.grade))];
  const byGrade = grades.map((g) => ({ grade: g, rows: classes.filter((c) => c.grade === g) }));

  return (
    <div className="space-y-6">
      <Card className="p-5">
        <AddClassForm grades={grades} />
      </Card>
      <Card>
        <CardHeader title={`Classes (${grades.length}) · sections (${classes.filter((c) => c.section).length})`} />
        {classes.length === 0 ? (
          <EmptyState>No classes yet. Add your first class above.</EmptyState>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className={theadRow}>
                  <th scope="col" className={th}>Class / section</th>
                  <th scope="col" className={`${th} text-right`}>Active students</th>
                  <th scope="col" className={th}>Class teacher</th>
                  <th scope="col" className={th}>Order</th>
                  <th scope="col" className={th}>Actions</th>
                </tr>
              </thead>
              {byGrade.map(({ grade, rows }) => (
                <tbody key={grade} className="divide-y divide-zinc-100 border-t border-zinc-200">
                  {rows.length > 1 || rows[0].section ? (
                    <tr className="bg-zinc-50">
                      <th scope="rowgroup" colSpan={5} className="px-5 py-2 text-left text-sm font-semibold text-zinc-950">
                        {grade}{" "}
                        <span className="font-normal text-zinc-500">
                          · {rows.reduce((n, r) => n + r._count.students, 0)} active students
                        </span>
                      </th>
                    </tr>
                  ) : null}
                  {rows.map((c) => (
                    <tr key={c.id}>
                      <td className={`${td} ${c.section ? "pl-9" : ""}`}>
                        <Link href={`/school/students?class=${c.id}`} className={rowLink}>
                          {c.section ? `Section ${c.section}` : c.name}
                        </Link>
                        {!c.isActive && (
                          <span className="ml-2">
                            <Badge>Hidden</Badge>
                          </span>
                        )}
                      </td>
                      <td className={`${td} text-right tabular-nums`}>{c._count.students}</td>
                      <td className={`${td} text-zinc-600`}>
                        {teachers
                          .filter((t) => t.classGroupId === c.id)
                          .map((t) => t.fullName)
                          .join(", ") || "—"}
                      </td>
                      <td className={`${td} tabular-nums text-zinc-600`}>{c.sortOrder}</td>
                      <td className={td}>
                        <div className="flex flex-wrap items-center gap-3">
                          <EditClassRow id={c.id} grade={c.grade} section={c.section} sortOrder={c.sortOrder} />
                          <ActionButton action={setClassActive} fields={{ classId: c.id, active: String(!c.isActive) }} label={c.isActive ? "Hide" : "Show"} link />
                          {!anyStudents(c.id) && <ActionButton action={deleteClass} fields={{ classId: c.id }} label="Delete" link variant="danger" confirm="Delete?" />}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        )}
      </Card>
      <p className="text-xs text-zinc-500">Hidden classes can’t be chosen for new students but keep their existing students. A class with students can’t be deleted.</p>
    </div>
  );
}
