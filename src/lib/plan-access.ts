import type { Tx } from "@/lib/db-scope";
import { isCurrent } from "@/lib/billing";

/*
 * What a school may do depends on its subscription (rule set 2026-11-30):
 *
 *   current subscription (TRIAL/ACTIVE, started, end date not reached)
 *       -> everything.
 *   expired / cancelled / never had one
 *       -> the School Admin can still sign in, look at everything, export
 *          and renew - but can NOT add students and can NOT mark
 *          attendance (scanner, counter, register, closing days).
 *
 * The end date is checked directly, so a subscription counts as expired
 * the moment its end date is reached, even before anything updates its
 * stored status. No Next.js imports, so scripts and tests can use it.
 */

export type PlanAccess = {
  active: boolean;
  /** The current subscription (null when not active). */
  current: { id: number; planId: number; endsAt: Date; studentLimit: number | null } | null;
  /** End of the most recent subscription (to say WHEN it expired), null if the school never had one. */
  lastEndedAt: Date | null;
};

export async function planAccess(tx: Tx, schoolId: number, now = new Date()): Promise<PlanAccess> {
  const subs = await tx.subscription.findMany({
    where: { schoolId },
    orderBy: { endsAt: "desc" },
    take: 5,
    select: { id: true, planId: true, status: true, startsAt: true, endsAt: true, studentLimit: true },
  });
  const cur = subs.find((s) => isCurrent(s, now)) ?? null;
  return {
    active: cur !== null,
    current: cur && { id: cur.id, planId: cur.planId, endsAt: cur.endsAt, studentLimit: cur.studentLimit },
    lastEndedAt: subs[0]?.endsAt ?? null,
  };
}

/** Shown wherever attendance is refused because the subscription is not active. */
export function attendanceBlockedMessage(access: PlanAccess, who: "admin" | "counter"): string {
  const what = access.lastEndedAt ? "Your school's subscription has expired" : "Your school has no active subscription";
  return who === "admin"
    ? `${what}, so attendance can't be marked. Renew it under My plan to continue.`
    : `${what}, so attendance can't be marked. Ask the School Admin to renew it.`;
}

/** Shown when adding students is refused because the subscription is not active. */
export function studentsBlockedMessage(access: PlanAccess): string {
  return `${access.lastEndedAt ? "Your subscription has expired" : "Your school has no active subscription"}, so new students can't be added. Renew it under My plan to continue.`;
}

export class PlanInactiveError extends Error {}

/** Throws PlanInactiveError (with a message for the user) unless the school may mark attendance. */
export async function assertAttendanceAllowed(tx: Tx, schoolId: number, who: "admin" | "counter"): Promise<void> {
  const access = await planAccess(tx, schoolId);
  if (!access.active) throw new PlanInactiveError(attendanceBlockedMessage(access, who));
}
