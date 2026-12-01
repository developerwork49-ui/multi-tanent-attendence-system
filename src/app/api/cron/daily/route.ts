import { timingSafeEqual } from "node:crypto";
import { jobSchoolDb, systemDb } from "@/lib/db";
import { autoFinalize } from "@/lib/finalize";
import { snapshotIfStale } from "@/lib/db-monitor";
import { deliverQueued } from "@/lib/email";

/**
 * Daily job (Vercel Cron, see vercel.json; 19:00 UTC = midnight in Pakistan):
 *  - closes every school's recent days automatically, each by its own
 *    schedule and time zone: once end + grace has passed and the counters
 *    have reported in, or at the latest 2 hours later (lib/finalize).
 *    Unscanned students become ABSENT (AUTO). Counter syncs/heartbeats and
 *    School Admin page views do the same during the day, so most days
 *    close within minutes; this job guarantees it even if nobody is online,
 *  - measures the database size for the growth history,
 *  - retries emails that could not be sent.
 *
 * Runs only when the CRON_SECRET environment variable is set (at least 16
 * characters); Vercel sends it as "Authorization: Bearer <secret>".
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  const given = req.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  const ok = secret.length >= 16 && given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  if (!ok) return Response.json({ ok: false }, { status: 401 });

  const schools = await systemDb((tx) => tx.school.findMany({ where: { status: "ACTIVE" }, select: { id: true, timezone: true } }));
  let closed = 0;
  let failed = 0;
  for (const s of schools) {
    try {
      closed += (await jobSchoolDb(s.id, (tx) => autoFinalize(tx, s.id, s.timezone))).length;
    } catch (e) {
      failed++;
      console.error("cron finalize failed for school", s.id, e);
    }
  }
  const measured = await systemDb((tx) => snapshotIfStale(tx, 12)).catch((e) => {
    console.error("cron snapshot failed", e);
    return false;
  });
  const emails = await deliverQueued({ limit: 100 }).catch((e) => {
    console.error("cron email retry failed", e);
    return null;
  });
  return Response.json({ ok: true, schools: schools.length, closed, failed, measured, emailsSent: emails?.sent ?? 0 }, { headers: { "Cache-Control": "no-store" } });
}
