import { getUserFromRequest } from "@/lib/auth";
import { messageReaders } from "@/lib/group-extras";

type Ctx = { params: Promise<{ id: string; messageId: string }> };

// Кто прочитал своё сообщение (в группе): участники, дочитавшие до него.
export async function GET(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  const { id, messageId } = await ctx.params;
  const result = await messageReaders(id, messageId, user.id);
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: result.status });
  }
  return Response.json({ readers: result.readers, total: result.total });
}
