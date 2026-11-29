import "server-only";
import { headers } from "next/headers";
import { counterOrNull, type CounterContext } from "@/lib/auth/dal";

/*
 * Helpers for the Counter Portal's JSON APIs. They answer 401 instead of
 * redirecting (the counter app shows "signed out" and keeps its data), and
 * refuse cross-site requests (the Origin must be this site).
 */

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

/** The signed-in counter operator, or a ready 401/403 response. */
export async function counterApi(req: Request): Promise<{ user: CounterContext } | { response: Response }> {
  if (req.method !== "GET") {
    // A full sync batch is a few KB; refuse anything absurdly large before reading it.
    if (Number(req.headers.get("content-length") ?? 0) > 256 * 1024) return { response: json({ ok: false, error: "Request too large." }, 413) };
    const h = await headers();
    const origin = h.get("origin");
    const host = h.get("x-forwarded-host") ?? h.get("host");
    let originHost: string | null = null;
    try {
      originHost = origin ? new URL(origin).host : null;
    } catch {
      originHost = null;
    }
    if (!originHost || !host || originHost !== host) return { response: json({ ok: false, error: "Cross-site request refused." }, 403) };
  }
  const user = await counterOrNull();
  if (!user) return { response: json({ ok: false, error: "signed-out" }, 401) };
  return { user };
}
