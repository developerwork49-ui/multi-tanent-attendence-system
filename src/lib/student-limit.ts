import "server-only";
import type { Tx } from "@/lib/db";
import { planAccess, studentsBlockedMessage } from "@/lib/plan-access";

/*
 * Student limit: a plan may allow at most N ACTIVE students (inactive
 * students - e.g. ones who left - do not count). The limit is the one
 * copied onto the school's CURRENT subscription; null = unlimited.
 *
 * It blocks GROWTH: adding, importing or reactivating students. Without a
 * current subscription (expired, or none) no students can be added at all.
 */

export type StudentCapacity = {
  limit: number | null;
  active: number;
  /** How many more can be added (null = unlimited). */
  remaining: number | null;
  /** "expired" = no current subscription: nothing can be added. */
  level: "unlimited" | "ok" | "warning" | "full" | "expired";
  /** Why nothing can be added ("expired" only). */
  blockedMessage: string | null;
};

/** Show a warning from this fraction of the limit. */
const WARN_AT = 0.9;

/** The message the user asked for when the plan's limit is reached. */
export const PLAN_LIMIT_MESSAGE = "Plan limit reached. Please upgrade to add more students.";

export async function studentCapacity(tx: Tx, schoolId: number): Promise<StudentCapacity> {
  const [access, active] = await Promise.all([planAccess(tx, schoolId), tx.student.count({ where: { schoolId, status: "ACTIVE" } })]);
  if (!access.active) return { limit: 0, active, remaining: 0, level: "expired", blockedMessage: studentsBlockedMessage(access) };
  const limit = access.current?.studentLimit ?? null;
  if (limit === null) return { limit, active, remaining: null, level: "unlimited", blockedMessage: null };
  const remaining = Math.max(0, limit - active);
  return { limit, active, remaining, level: active >= limit ? "full" : active >= limit * WARN_AT ? "warning" : "ok", blockedMessage: null };
}

export class StudentLimitError extends Error {}

/**
 * Whether an import that CREATES `creating` new students fits the plan.
 * Updating students who already exist never counts (it adds nobody), so an
 * update-only import works even when the school is at or over its limit
 * (e.g. after a downgrade) - the same as editing one student by hand.
 */
export function importFits(c: StudentCapacity, creating: number): boolean {
  if (creating <= 0) return true;
  if (c.level === "expired") return false;
  return c.limit === null || c.active + creating <= c.limit;
}

/** The message shown when `adding` more students would go over the limit (or the plan is not active). */
export function limitMessage(c: StudentCapacity, adding: number): string {
  if (c.level === "expired") return c.blockedMessage ?? "Your subscription is not active, so new students can't be added.";
  const detail =
    c.remaining === 0
      ? `Your plan allows up to ${c.limit!.toLocaleString("en-US")} active students and you already have ${c.active.toLocaleString("en-US")}.`
      : `Your plan allows up to ${c.limit!.toLocaleString("en-US")} active students. You have ${c.active.toLocaleString("en-US")}, so only ${c.remaining!.toLocaleString("en-US")} more can be added (you tried ${adding.toLocaleString("en-US")}).`;
  return `${PLAN_LIMIT_MESSAGE} ${detail}`;
}

/**
 * Throws StudentLimitError if `adding` more active students would exceed
 * the limit, or the school has no current subscription. Call INSIDE the
 * transaction that adds them: it takes a per-school lock first, so two
 * additions at the same moment can't both squeeze past the limit.
 */
export async function assertStudentRoom(tx: Tx, schoolId: number, adding: number): Promise<StudentCapacity> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('student-capacity'), ${schoolId})`;
  const c = await studentCapacity(tx, schoolId);
  if (c.level === "expired" || (c.limit !== null && c.active + adding > c.limit)) throw new StudentLimitError(limitMessage(c, adding));
  return c;
}
