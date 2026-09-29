import { getUserFromRequest } from "@/lib/auth";
import { recordViews } from "@/lib/channels";
import { hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

type Ctx = { params: Promise<{ id: string }> };

// Отметить просмотр постов канала: { ids: [id поста] } (до 100 за раз).
// Каждый человек считается один раз на пост.
export async function POST(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });
  const limited = await hitRateLimit(`views:${user.id}`, 120, 60);
  if (!limited.ok) return tooManyAttempts(limited.retryAfter);

  let body: { ids?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  const { id } = await ctx.params;
  const result = await recordViews(id, user.id, body.ids);
  if (!result.ok) return Response.json({ error: result.reason }, { status: result.reason === "Канал не найден" ? 404 : 400 });
  return Response.json({ ok: true });
}
