import type { Metadata } from "next";
import { Suspense } from "react";
import { requireSchoolAdmin } from "@/lib/auth/dal";
import { schoolDb } from "@/lib/db";
import { PageSkeleton } from "@/components/page-skeleton";
import { Card, Crumbs, PageHeader } from "@/components/ui";
import { EMPTY_TEACHER, TeacherForm } from "../teacher-form";

export const metadata: Metadata = { title: "Add teacher" };

export default function NewTeacherPage() {
  return (
    <>
      <PageHeader title="Add teacher" eyebrow={<Crumbs items={[["Teachers", "/school/teachers"], ["Add"]]} />} />
      <Suspense fallback={<PageSkeleton />}>
        <Content />
      </Suspense>
    </>
  );
}

async function Content() {
  const user = await requireSchoolAdmin();
  const classes = await schoolDb(user, (tx) =>
    tx.classGroup.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], select: { id: true, name: true } }),
  );
  return (
    <Card className="max-w-3xl p-5">
      <TeacherForm initial={EMPTY_TEACHER} classes={classes} />
    </Card>
  );
}
