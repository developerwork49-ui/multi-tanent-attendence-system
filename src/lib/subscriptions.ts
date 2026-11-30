import "server-only";
import type { Plan } from "@/generated/prisma/client";
import type { Tx } from "@/lib/db";
import { periodEnd } from "@/lib/billing";
import { startOfDayInZone, todayInZone } from "@/lib/dates";

/**
 * Closes the school's current subscription(s) so a new one can start:
 * ones already past their end date become EXPIRED, the rest CANCELLED.
 * Returns the closed ids. Never touches any school data.
 */
export async function closeCurrent(tx: Tx, schoolId: number, now: Date): Promise<number[]> {
  const open = await tx.subscription.findMany({
    where: { schoolId, status: { in: ["ACTIVE", "TRIAL"] } },
    select: { id: true, endsAt: true },
  });
  for (const s of open) {
    await tx.subscription.update({
      where: { id: s.id },
      data: { status: s.endsAt <= now ? "EXPIRED" : "CANCELLED" },
    });
  }
  return open.map((s) => s.id);
}

/**
 * Starts a new ACTIVE subscription on `plan` for one billing period from
 * today (in the school's time zone), replacing any current one. Limits are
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
    /**
     * Renewal before the end date: the new period is added on top of the
     * days still left (the end date moves one billing period later).
     */
    extendFrom?: string | null;
  },
) {
  const now = new Date();
  const closed = await closeCurrent(tx, opts.schoolId, now);
  const startsOn = todayInZone(opts.timezone);
  const base = opts.extendFrom && opts.extendFrom > startsOn ? opts.extendFrom : startsOn;
  const endsOn = periodEnd(base, opts.plan.billingPeriod);
  const sub = await tx.subscription.create({
    data: {
      schoolId: opts.schoolId,
      planId: opts.plan.id,
      status: "ACTIVE",
      storageLimitBytes: opts.plan.storageLimitBytes,
      studentLimit: opts.plan.studentLimit,
      priceMinor: opts.priceMinor,
      currency: opts.currency,
      startsAt: startOfDayInZone(startsOn, opts.timezone),
      endsAt: startOfDayInZone(endsOn, opts.timezone),
      notes: opts.notes ?? null,
    },
  });
  return { subscription: sub, closed, startsOn, endsOn };
}
