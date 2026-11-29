import "server-only";
import { io } from "next/cache";
import { prisma } from "@/lib/prisma";
import {
  withCounterScope,
  withPlatformScope,
  withPublicScope,
  withSchoolScope,
  withStudentCardScope,
  withSystemScope,
  type Tx,
} from "@/lib/db-scope";
import type { CounterContext, CurrentUser, SchoolAdminContext } from "@/lib/auth/dal";

/**
 * The ONLY way app code should touch the database.
 *
 *   const user = await requireSchoolAdmin();
 *   const students = await schoolDb(user, tx => tx.student.findMany());
 *
 * The school comes from the verified session - never from the URL or a
 * form - and PostgreSQL itself filters every query to that school.
 */

export type { Tx };

/*
 * `await io()` tells Next.js that request-time work follows: Prisma
 * transactions create random ids (crypto.randomUUID) and we compare
 * against the current time, which must never be baked into a
 * prerendered page shell.
 */

type Options = { timeout?: number };

/** School Admin work: sees and changes only their own school's rows. */
export async function schoolDb<T>(
  user: SchoolAdminContext,
  fn: (tx: Tx) => Promise<T>,
  options?: Options,
) {
  await io();
  return withSchoolScope(prisma, user.school.id, fn, options);
}

/** Counter operator work: own school's students (read) and attendance. Re-checks the role. */
export async function counterDb<T>(user: CounterContext, fn: (tx: Tx) => Promise<T>, options?: Options) {
  if (user.role !== "COUNTER") throw new Error("counterDb: counter login required");
  await io();
  return withCounterScope(prisma, user.school.id, fn, options);
}

/** Super Admin work: whole platform. Re-checks the role as a safety net. */
export async function platformDb<T>(
  user: CurrentUser,
  fn: (tx: Tx) => Promise<T>,
  options?: Options,
) {
  if (user.role !== "SUPER_ADMIN") {
    throw new Error("platformDb: Super Admin required");
  }
  await io();
  return withPlatformScope(prisma, fn, options);
}

/**
 * Public website (no login): active plans, submitting a request or contact
 * message, and reading one request by its private status-link token hash.
 */
export async function publicDb<T>(fn: (tx: Tx) => Promise<T>, options?: Options & { requestTokenHash?: string }) {
  await io();
  return withPublicScope(prisma, fn, options);
}

/** Public student card: one student by CNIC + date of birth, read-only (see db-scope). */
export async function studentCardDb<T>(cnic: string, dob: string, fn: (tx: Tx) => Promise<T>) {
  await io();
  return withStudentCardScope(prisma, cnic, dob, fn);
}

/**
 * Background jobs (no user): ONE school's rows only, under the same
 * Row-Level Security as its School Admin. The school id must come from
 * the job itself (e.g. a list of schools), never from a request.
 */
export async function jobSchoolDb<T>(schoolId: number, fn: (tx: Tx) => Promise<T>, options?: Options) {
  await io();
  return withSchoolScope(prisma, schoolId, fn, options);
}

/** Internal plumbing only (login, sessions, audit, outgoing email). Not for user-requested data. */
export async function systemDb<T>(fn: (tx: Tx) => Promise<T>, options?: Options) {
  await io();
  return withSystemScope(prisma, fn, options);
}
