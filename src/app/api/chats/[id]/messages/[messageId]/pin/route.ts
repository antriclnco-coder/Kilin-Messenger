import { getUserFromRequest } from "@/lib/auth";
import { setMessagePinned } from "@/lib/chat-extras";

type Ctx = { params: Promise<{ id: string; messageId: string }> };

// Закрепить / открепить сообщение: { pinned: true | false }.
export async function POST(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: { pinned?: boolean };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const { id, messageId } = await ctx.params;
  const result = await setMessagePinned(id, messageId, user.id, body.pinned !== false);
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  return Response.json({ ok: true });
}
