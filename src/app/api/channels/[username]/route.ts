import { getUserFromRequest } from "@/lib/auth";
import { channelByUsername, joinChannel } from "@/lib/channels";
import { hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

type Ctx = { params: Promise<{ username: string }> };

// Публичный канал по имени: GET — карточка (можно смотреть, не подписываясь),
// POST — подписаться.
export async function GET(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });
  const limited = await hitRateLimit(`channel-view:${user.id}`, 60, 60);
  if (!limited.ok) return tooManyAttempts(limited.retryAfter);

  const { username } = await ctx.params;
  const channel = await channelByUsername(username, user.id);
  if (!channel) return Response.json({ error: "Канал не найден" }, { status: 404 });
  return Response.json({ channel });
}

export async function POST(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });
  const limited = await hitRateLimit(`channel-join:${user.id}`, 30, 60);
  if (!limited.ok) return tooManyAttempts(limited.retryAfter);

  const { username } = await ctx.params;
  const result = await joinChannel(username, user.id);
  if (!result.ok) return Response.json({ error: result.reason }, { status: 400 });
  return Response.json({ ok: true, chatId: result.chatId });
}
