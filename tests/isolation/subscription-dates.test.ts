/**
 * Plan changes and renewals: the new subscription always starts NOW and
 * runs for one billing period from now. Nothing of the old subscription's
 * dates is kept (an early renewal used to add a month after the old end
 * date, e.g. into 2027).
 *
 *   npm run test:isolation
 *
 * Runs straight against the database (no web server, no build).
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { cleanup, db, makeSchool, sys } from "../e2e/lib";
import { periodEndAt, startSubscription } from "../../src/lib/subscriptions";
import { isCurrent } from "../../src/lib/billing";

after(async () => {
  await cleanup();
  await db.$disconnect();
});

const DAY = 86_400_000;

test("subscription dates on plan change / renewal", async (t) => {
  await t.test("one billing period from now, same time of day, in the school's zone", () => {
    // 31 Jan 14:30 in Karachi (UTC+5) + 1 month = 28 Feb 14:30 (short month).
    const now = new Date("2026-01-31T09:30:00Z");
    assert.equal(periodEndAt(now, "MONTHLY", "Asia/Karachi").endsAt.toISOString(), "2026-02-28T09:30:00.000Z");
    assert.equal(periodEndAt(new Date("2026-12-01T07:15:00Z"), "MONTHLY", "Asia/Karachi").endsAt.toISOString(), "2027-01-01T07:15:00.000Z");
    assert.equal(periodEndAt(new Date("2026-12-01T07:15:00Z"), "QUARTERLY", "Asia/Karachi").endsAt.toISOString(), "2027-03-01T07:15:00.000Z");
    assert.equal(periodEndAt(new Date("2026-12-01T07:15:00Z"), "YEARLY", "Asia/Karachi").endsAt.toISOString(), "2027-12-01T07:15:00.000Z");
  });

  for (const kind of ["upgrade to another plan", "early renewal of the same plan"] as const) {
    await t.test(`${kind}: starts now, ends now + 1 month, old end date dropped`, async () => {
      const school = await makeSchool();
      // The old subscription still has a long time left (ends in ~13 months).
      const old = await sys((tx) => tx.subscription.findFirstOrThrow({ where: { schoolId: school.id }, include: { plan: true } }));
      await sys((tx) => tx.subscription.update({ where: { id: old.id }, data: { endsAt: new Date(Date.now() + 400 * DAY) } }));
      const plan =
        kind === "early renewal of the same plan"
          ? old.plan
          : await sys((tx) => tx.plan.create({ data: { name: `${old.plan.name}-big`, storageLimitBytes: BigInt(200 * 1024 * 1024), priceMinor: 5000, currency: "PKR", billingPeriod: "MONTHLY" } }));

      const before = Date.now();
      const { subscription: fresh } = await sys((tx) =>
        startSubscription(tx, { schoolId: school.id, timezone: "Asia/Karachi", plan, priceMinor: plan.priceMinor, currency: "PKR", notes: kind }),
      );
      const after = Date.now();

      // Starts now (not at the old end date, not at midnight).
      assert.ok(fresh.startsAt.getTime() >= before - 5 && fresh.startsAt.getTime() <= after + 5, "starts now");
      assert.equal(fresh.endsAt.getTime(), periodEndAt(fresh.startsAt, "MONTHLY", "Asia/Karachi").endsAt.getTime());
      const days = (fresh.endsAt.getTime() - fresh.startsAt.getTime()) / DAY;
      assert.ok(days >= 28 && days <= 31.05, `one month, got ${days} days`);
      assert.ok(fresh.endsAt.getTime() < Date.now() + 32 * DAY, "the old ~13-month end date is NOT kept");
      assert.ok(isCurrent(fresh), "access is active straight away");

      // The old subscription is closed at the same moment: no days left on it.
      const closed = await sys((tx) => tx.subscription.findUniqueOrThrow({ where: { id: old.id } }));
      assert.equal(closed.status, "CANCELLED");
      assert.equal(closed.endsAt.getTime(), fresh.startsAt.getTime());
      const current = await sys((tx) => tx.subscription.findMany({ where: { schoolId: school.id, status: { in: ["ACTIVE", "TRIAL"] } } }));
      assert.deepEqual(current.map((s) => s.id), [fresh.id], "exactly one current subscription");
    });
  }

  await t.test("an expired subscription is renewed from now (not from the old end date)", async () => {
    const school = await makeSchool();
    const old = await sys((tx) => tx.subscription.findFirstOrThrow({ where: { schoolId: school.id }, include: { plan: true } }));
    const oldEnd = new Date(Date.now() - 10 * DAY);
    await sys((tx) => tx.subscription.update({ where: { id: old.id }, data: { startsAt: new Date(Date.now() - 40 * DAY), endsAt: oldEnd } }));
    const { subscription: fresh } = await sys((tx) =>
      startSubscription(tx, { schoolId: school.id, timezone: "Asia/Karachi", plan: old.plan, priceMinor: 1, currency: "PKR" }),
    );
    assert.ok(Math.abs(fresh.startsAt.getTime() - Date.now()) < 60_000);
    assert.ok(fresh.endsAt.getTime() > Date.now() + 27 * DAY);
    const closed = await sys((tx) => tx.subscription.findUniqueOrThrow({ where: { id: old.id } }));
    assert.equal(closed.status, "EXPIRED");
    assert.equal(closed.endsAt.getTime(), oldEnd.getTime(), "an already-ended subscription keeps its real end date");
  });
});
