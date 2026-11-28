import "server-only";
import type { BillingPeriod } from "@/generated/prisma/client";
import { publicDb } from "@/lib/db";
import { formatBytes } from "@/lib/format";

/** A plan as shown on the public website (only active plans are ever loaded). */
export type PublicPlan = {
  id: number;
  name: string;
  description: string | null;
  priceMinor: number;
  currency: string;
  billingPeriod: BillingPeriod;
  storageLimitBytes: bigint;
  studentLimit: number | null;
  features: string[];
};

const PLAN_SELECT = {
  id: true,
  name: true,
  description: true,
  priceMinor: true,
  currency: true,
  billingPeriod: true,
  storageLimitBytes: true,
  studentLimit: true,
  features: true,
} as const;

/**
 * Active plans for the public website, in pricing-page order. Runs in the
 * public database scope: the database itself hides inactive plans.
 */
export async function listPublicPlans(): Promise<PublicPlan[]> {
  return publicDb((tx) =>
    tx.plan.findMany({
      where: { isActive: true },
      orderBy: [{ sortOrder: "asc" }, { priceMinor: "asc" }, { name: "asc" }],
      select: PLAN_SELECT,
    }),
  );
}

/** One active plan for the public website, or null if missing/retired. */
export async function getPublicPlan(id: number): Promise<PublicPlan | null> {
  return publicDb((tx) => tx.plan.findFirst({ where: { id, isActive: true }, select: PLAN_SELECT }));
}

const PER: Record<BillingPeriod, string> = { MONTHLY: "month", QUARTERLY: "quarter", YEARLY: "year" };

/** "PKR 2,500" (no decimals when whole) or "PKR 2,500.50". */
export function formatPrice(minor: number, currency: string): string {
  const whole = minor % 100 === 0;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      currencyDisplay: "code",
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: whole ? 0 : 2,
    }).format(minor / 100);
  } catch {
    return `${currency} ${(minor / 100).toFixed(whole ? 0 : 2)}`;
  }
}

/** "month" / "quarter" / "year". */
export function periodWord(period: BillingPeriod): string {
  return PER[period];
}

/** "Up to 500 students" or "Unlimited students". */
export function studentLimitLabel(limit: number | null): string {
  return limit === null ? "Unlimited students" : `Up to ${limit.toLocaleString("en-US")} students`;
}

/** "1 GB storage". */
export function storageLabel(bytes: bigint | number): string {
  return `${formatBytes(bytes)} storage`;
}
