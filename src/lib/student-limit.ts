import "server-only";
import type { Tx } from "@/lib/db";
import { isCurrent } from "@/lib/billing";

/*
 * Student limit: a plan may allow at most N ACTIVE students (inactive
 * students - e.g. ones who left - do not count). The limit is the one
 * copied onto the school's CURRENT subscription; null = unlimited.
 *
 * Like the storage quota, it only blocks GROWTH: adding, importing or
 * reactivating students. Attendance is never blocked.
 */

export type StudentCapacity = {
  limit: number | null;
  active: number;
  /** How many more can be added (null = unlimited). */
  remaining: number | null;
  level: "unlimited" | "ok" | "warning" | "full";
};

/** Show a warning from this fraction of the limit. */
const WARN_AT = 0.9;

export async function studentCapacity(tx: Tx, schoolId: number): Promise<StudentCapacity> {
  const [subs, active] = await Promise.all([
    tx.subscription.findMany({
      where: { schoolId, status: { in: ["ACTIVE", "TRIAL"] } },
      select: { status: true, startsAt: true, endsAt: true, studentLimit: true },
    }),
    tx.student.count({ where: { schoolId, status: "ACTIVE" } }),
  ]);
  const limit = subs.find((s) => isCurrent(s))?.studentLimit ?? null;
  if (limit === null) return { limit, active, remaining: null, level: "unlimited" };
  const remaining = Math.max(0, limit - active);
  return { limit, active, remaining, level: active >= limit ? "full" : active >= limit * WARN_AT ? "warning" : "ok" };
}

export class StudentLimitError extends Error {}

/** The message shown when `adding` more students would go over the limit. */
export function limitMessage(c: StudentCapacity, adding: number): string {
  const plan = `Your plan allows up to ${c.limit!.toLocaleString("en-US")} active students`;
  if (c.remaining === 0) {
    return `${plan} and you already have ${c.active.toLocaleString("en-US")}. Deactivate students who have left, or upgrade your plan under My plan.`;
  }
  return `${plan}. You have ${c.active.toLocaleString("en-US")}, so only ${c.remaining!.toLocaleString("en-US")} more can be added (you tried ${adding.toLocaleString("en-US")}). Upgrade your plan under My plan for more.`;
}

/**
 * Throws StudentLimitError if `adding` more active students would exceed
 * the limit. Call INSIDE the transaction that adds them: it takes a
 * per-school lock first, so two additions at the same moment can't both
 * squeeze past the limit.
 */
export async function assertStudentRoom(tx: Tx, schoolId: number, adding: number): Promise<StudentCapacity> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('student-capacity'), ${schoolId})`;
  const c = await studentCapacity(tx, schoolId);
  if (c.limit !== null && c.active + adding > c.limit) throw new StudentLimitError(limitMessage(c, adding));
  return c;
}
