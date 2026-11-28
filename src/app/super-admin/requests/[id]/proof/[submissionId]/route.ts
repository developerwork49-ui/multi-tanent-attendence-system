import { requireSuperAdmin } from "@/lib/auth/dal";
import { platformDb } from "@/lib/db";
import { toId } from "@/lib/form";

/**
 * Shows a payment proof (receipt image or PDF) to the Super Admin only.
 * Sent with a sandbox policy and nosniff, so an uploaded file can never
 * run scripts in the portal.
 */
export async function GET(_req: Request, ctx: RouteContext<"/super-admin/requests/[id]/proof/[submissionId]">) {
  const user = await requireSuperAdmin();
  const p = await ctx.params;
  const requestId = toId(p.id);
  const submissionId = toId(p.submissionId);
  if (!requestId || !submissionId) return new Response("Not found", { status: 404 });
  const s = await platformDb(user, (tx) =>
    tx.paymentSubmission.findFirst({ where: { id: submissionId, requestId }, select: { proofData: true, proofContentType: true } }),
  );
  if (!s?.proofData || !s.proofContentType) return new Response("Not found", { status: 404 });
  const ext = s.proofContentType === "application/pdf" ? "pdf" : s.proofContentType.split("/")[1];
  return new Response(new Uint8Array(s.proofData), {
    headers: {
      "Content-Type": s.proofContentType,
      "Content-Disposition": `inline; filename="payment-proof-${submissionId}.${ext}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self'; object-src 'self'; style-src 'unsafe-inline'",
    },
  });
}
