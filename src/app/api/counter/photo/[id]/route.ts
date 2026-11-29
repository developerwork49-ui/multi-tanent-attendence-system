import { counterDb } from "@/lib/db";
import { counterApi } from "@/lib/counter-api";
import { toId } from "@/lib/form";

/** A student's photo for the counter (own school only; other schools' ids give 404). */
export async function GET(req: Request, ctx: RouteContext<"/api/counter/photo/[id]">) {
  const auth = await counterApi(req);
  if ("response" in auth) return auth.response;
  const studentId = toId((await ctx.params).id);
  if (!studentId) return new Response("Not found", { status: 404 });
  const photo = await counterDb(auth.user, (tx) => tx.studentPhoto.findUnique({ where: { studentId }, select: { data: true, contentType: true } }));
  if (!photo) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(photo.data), {
    headers: { "Content-Type": photo.contentType, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" },
  });
}
