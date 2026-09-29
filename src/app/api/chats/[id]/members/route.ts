import { getUserFromRequest } from "@/lib/auth";
import { channelPeople } from "@/lib/channels";

type Ctx = { params: Promise<{ id: string }> };

// Люди канала для админов, постранично:
// ?filter=subscribers|admins|banned&offset=0&limit=50.
export async function GET(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });

  const { id } = await ctx.params;
  const params = new URL(request.url).searchParams;
  const filter = params.get("filter") ?? "subscribers";
  if (filter !== "subscribers" && filter !== "admins" && filter !== "banned") {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  const result = await channelPeople(id, user.id, filter, Number(params.get("offset")), Number(params.get("limit")));
  if (!result.ok) return Response.json({ error: result.reason }, { status: result.reason === "Канал не найден" ? 404 : 403 });
  return Response.json({ members: result.people, total: result.total });
}
