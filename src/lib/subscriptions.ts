import type { Plan } from "@/generated/prisma/client";
import type { Tx } from "@/lib/db";
import { periodEnd } from "@/lib/billing";
import { startOfDayInZone, todayInZone } from "@/lib/dates";

/**
 * Closes the school's current subscription(s) so a new one can start:
 * ones already past their end date become EXPIRED, the rest CANCELLED and
 * end NOW (their remaining days are not kept or carried over). Returns
 * the closed ids. Never touches any school data.
 */
export async function closeCurrent(tx: Tx, schoolId: number, now: Date): Promise<number[]> {
  const open = await tx.subscription.findMany({
    where: { schoolId, status: { in: ["ACTIVE", "TRIAL"] } },
    select: { id: true, startsAt: true, endsAt: true },
  });
  for (const s of open) {
    const expired = s.endsAt <= now;
    await tx.subscription.update({
      where: { id: s.id, schoolId },
      data: expired ? { status: "EXPIRED" } : { status: "CANCELLED", ...(s.startsAt < now && { endsAt: now }) },
    });
  }
  return open.map((s) => s.id);
}

/**
 * `now` plus whole billing periods, at the same time of day in the
 * school's time zone (1 Dec 14:30 + 1 month = 1 Jan 14:30).
 */
export function periodEndAt(now: Date, period: Plan["billingPeriod"], timezone: string): { endsAt: Date; startsOn: string; endsOn: string } {
  const startsOn = todayInZone(timezone, now);
  const endsOn = periodEnd(startsOn, period);
  const sinceMidnight = now.getTime() - startOfDayInZone(startsOn, timezone).getTime();
  return { endsAt: new Date(startOfDayInZone(endsOn, timezone).getTime() + sinceMidnight), startsOn, endsOn };
}

/**
 * Starts a new ACTIVE subscription on `plan`, replacing any current one.
 * It always starts NOW and ends one billing period from now: nothing of
 * the old subscription's dates is kept (an upgrade or renewal approved
 * on 1 Dec runs until 1 Jan, whatever the old end date was). Limits are
 * COPIED from the plan, so later plan edits never change this customer.
 * The new limits replace the old ones (a 1.5 GB plan gives 1.5 GB in
 * total); existing students, attendance and photos are untouched.
 */
export async function startSubscription(
  tx: Tx,
  opts: {
    schoolId: number;
    timezone: string;
    plan: Plan;
    priceMinor: number;
    currency: string;
    notes?: string | null;
  },
) {
  const now = new Date();
  const closed = await closeCurrent(tx, opts.schoolId, now);
  const { endsAt, startsOn, endsOn } = periodEndAt(now, opts.plan.billingPeriod, opts.timezone);
  const sub = await tx.subscription.create({
    data: {
      schoolId: opts.schoolId,
      planId: opts.plan.id,
      status: "ACTIVE",
      storageLimitBytes: opts.plan.storageLimitBytes,
      studentLimit: opts.plan.studentLimit,
      priceMinor: opts.priceMinor,
      currency: opts.currency,
      startsAt: now,
      endsAt,
      notes: opts.notes ?? null,
    },
  });
  return { subscription: sub, closed, startsOn, endsOn };
}
