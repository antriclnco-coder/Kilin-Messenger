import { cookies } from "next/headers";
import { getUserFromRequest } from "@/lib/auth";
import { toggleReaction } from "@/lib/chat-store";

type Ctx = { params: Promise<{ id: string; messageId: string }> };

export async function POST(request: Request, ctx: Ctx) {
  const cookieStore = await cookies();
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: { emoji?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const { id, messageId } = await ctx.params;
  const result = await toggleReaction(id, messageId, user.id, body.emoji ?? "");
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  return Response.json({ ok: true });
}
