import { cookies } from "next/headers";
import { getUserFromRequest } from "@/lib/auth";
import { deleteMessage } from "@/lib/chat-store";

type Ctx = { params: Promise<{ id: string; messageId: string }> };

export async function POST(request: Request, ctx: Ctx) {
  const cookieStore = await cookies();
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  const { id, messageId } = await ctx.params;
  const result = await deleteMessage(id, messageId, user.id);
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  return Response.json({ ok: true });
}
