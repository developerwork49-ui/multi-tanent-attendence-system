import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { toId } from "@/lib/form";
import { PageSkeleton } from "@/components/page-skeleton";
import { ActionButton } from "@/components/action-button";
import { Alert, Badge, Card, CardHeader, Crumbs, PageHeader } from "@/components/ui";
import { TeacherForm } from "../teacher-form";
import { deleteTeacher, setTeacherActive } from "../actions";

export const metadata: Metadata = { title: "Teacher" };

export default function TeacherPage(props: PageProps<"/school/teachers/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Content {...props} />
    </Suspense>
  );
}

async function Content({ params, searchParams }: PageProps<"/school/teachers/[id]">) {
  const user = await requireSchoolAdmin();
  const id = toId((await params).id);
  if (!id) notFound();
  const created = (await searchParams).created === "1";
  const data = await schoolDb(user, async (tx) => ({
    t: await tx.teacher.findUnique({ where: { id } }),
    classes: await tx.classGroup.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true } }),
  }));
  const t = data.t;
  if (!t) notFound();
  return (
    <>
      <PageHeader
        title={t.fullName}
        eyebrow={<Crumbs items={[["Teachers", "/school/teachers"], [t.fullName]]} />}
        actions={t.isActive ? <Badge tone="green" dot>Current</Badge> : <Badge dot>Left</Badge>}
      />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          {created && <Alert tone="success">Teacher added.</Alert>}
          <Card className="p-5">
            <TeacherForm
              teacherId={t.id}
              classes={data.classes}
              initial={{
                fullName: t.fullName,
                employeeCode: t.employeeCode ?? "",
                phone: t.phone ?? "",
                email: t.email ?? "",
                subjects: t.subjects ?? "",
                qualification: t.qualification ?? "",
                classGroupId: t.classGroupId ? String(t.classGroupId) : "",
                joinedOn: t.joinedOn ? t.joinedOn.toISOString().slice(0, 10) : "",
                notes: t.notes ?? "",
              }}
            />
          </Card>
        </div>
        <Card className="h-fit">
          <CardHeader title="Status" />
          <div className="space-y-4 px-5 py-4 text-sm text-zinc-600">
            <p>{t.isActive ? "Mark a teacher as left when they leave the school. Their details are kept." : "This teacher has left the school."}</p>
            <ActionButton
              action={setTeacherActive}
              fields={{ teacherId: t.id, active: String(!t.isActive) }}
              label={t.isActive ? "Mark as left" : "Mark as current"}
              confirm={t.isActive ? "Mark as left?" : undefined}
            />
            <div className="border-t border-zinc-100 pt-4">
              <ActionButton action={deleteTeacher} fields={{ teacherId: t.id }} label="Delete permanently" variant="danger" link confirm="Delete this teacher for good?" />
            </div>
          </div>
        </Card>
      </div>
    </>
  );
}
