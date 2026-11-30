import { counterApi, json } from "@/lib/counter-api";
import { DeviceConflict, syncBody, syncCounter } from "@/lib/counter-sync";
import { PlanInactiveError } from "@/lib/plan-access";

/**
 * Receives a batch of arrivals saved on a counter device (online or
 * offline) and applies each one exactly once. See lib/counter-sync.
 * An empty batch is a heartbeat: it tells the server the device is
 * alive and how many scans it still holds.
 */
export async function POST(req: Request) {
  const auth = await counterApi(req);
  if ("response" in auth) return auth.response;
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return json({ ok: false, error: "Invalid request." }, 400);
  }
  const parsed = syncBody.safeParse(raw);
  if (!parsed.success) return json({ ok: false, error: "Invalid request." }, 400);
  try {
    return json({ ok: true, ...(await syncCounter(auth.user, parsed.data)) });
  } catch (error) {
    if (error instanceof DeviceConflict) return json({ ok: false, error: "device-conflict" }, 409);
    // Subscription not active: nothing is marked and the device keeps its scans.
    if (error instanceof PlanInactiveError) return json({ ok: false, error: error.message, code: "subscription-inactive" }, 402);
    throw error;
  }
}
