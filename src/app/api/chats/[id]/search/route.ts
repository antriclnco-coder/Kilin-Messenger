import { getUserFromRequest } from "@/lib/auth";
import { searchChat } from "@/lib/chat-extras";

type Ctx = { params: Promise<{ id: string }> };

// Поиск по всей истории чата: ?q=текст. Новые совпадения — первыми.
export async function GET(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  const { id } = await ctx.params;
  const query = new URL(request.url).searchParams.get("q") ?? "";
  const results = await searchChat(id, user.id, query.slice(0, 100));
  if (!results) {
    return Response.json({ error: "Чат не найден" }, { status: 404 });
  }
  return Response.json({ results });
}
