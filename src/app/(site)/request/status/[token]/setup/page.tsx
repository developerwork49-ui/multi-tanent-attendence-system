import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { publicDb, systemDb } from "@/lib/db";
import { hashStatusToken, isStatusToken, requestRef, setupExpired } from "@/lib/requests";
import { Alert, ButtonLink } from "@/components/ui";
import { container } from "@/components/site/site-chrome";
import { SetupForm } from "@/components/site/forms";

export const metadata: Metadata = {
  title: "Set up your login",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function SetupPage(props: PageProps<"/request/status/[token]/setup">) {
  return (
    <section className="bg-zinc-50">
      <div className={`${container} flex justify-center py-16`}>
        <div className="w-full max-w-sm">
          <Suspense fallback={<div className="h-80 animate-pulse rounded-lg bg-white" />}>
            <Setup {...props} />
          </Suspense>
        </div>
      </div>
    </section>
  );
}

async function Setup({ params }: PageProps<"/request/status/[token]/setup">) {
  const { token } = await params;
  if (!isStatusToken(token)) notFound();
  const hash = hashStatusToken(token);
  const r = await publicDb(
    (tx) =>
      tx.subscriptionRequest.findFirst({
        where: { statusTokenHash: hash },
        select: { id: true, type: true, status: true, schoolName: true, adminUserId: true, activatedAt: true, setupCompletedAt: true },
      }),
    { requestTokenHash: hash },
  );
  if (!r || r.type !== "NEW_SCHOOL") notFound();
  const back = (
    <p className="mt-6 text-center text-sm">
      <Link href={`/request/status/${token}`} className="text-zinc-500 hover:text-zinc-950">
        <span aria-hidden>←</span> Back to {requestRef(r.id)}
      </Link>
    </p>
  );

  if (r.status !== "COMPLETED" || !r.adminUserId || !r.activatedAt) {
    return (
      <>
        <Alert tone="info">Your school portal is not active yet. This page opens once your payment has been verified.</Alert>
        {back}
      </>
    );
  }
  if (r.setupCompletedAt || setupExpired(r.activatedAt)) {
    return (
      <>
        <Alert tone="info">
          {r.setupCompletedAt ? "Your login is already set up." : "This setup link has expired. Please contact us and we will reset your password."}
        </Alert>
        <ButtonLink href="/login" className="mt-4 w-full">
          Log in
        </ButtonLink>
        {back}
      </>
    );
  }

  // Internal lookup of the admin's sign-in email (the token above proved who this is).
  const admin = await systemDb((tx) => tx.user.findUnique({ where: { id: r.adminUserId! }, select: { email: true } }));
  if (!admin) notFound();
  return (
    <>
      <div className="rounded-lg border border-zinc-200 bg-white p-8">
        <h1 className="text-xl font-semibold tracking-tight text-zinc-950">Set up your login</h1>
        <p className="mt-1 text-sm text-zinc-500">Choose the password for the School Admin of {r.schoolName}.</p>
        <div className="mt-6">
          <SetupForm token={token} email={admin.email} />
        </div>
      </div>
      {back}
    </>
  );
}
