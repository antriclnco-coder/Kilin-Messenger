import { getUserFromRequest } from "@/lib/auth";
import { channelByUsername } from "@/lib/channels";
import { getChatMessages } from "@/lib/chat-store";
import { hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

type Ctx = { params: Promise<{ username: string }> };

// Посты публичного канала без подписки (только чтение): ?limit=N (до 50).
// Просмотры не считаются, «прочитано» не отмечается.
export async function GET(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });
  const limited = await hitRateLimit(`channel-view:${user.id}`, 60, 60);
  if (!limited.ok) return tooManyAttempts(limited.retryAfter);

  const { username } = await ctx.params;
  const channel = await channelByUsername(username, user.id);
  if (!channel) return Response.json({ error: "Канал не найден" }, { status: 404 });

  const limit = Math.min(Math.max(Math.floor(Number(new URL(request.url).searchParams.get("limit"))) || 30, 1), 50);
  const result = await getChatMessages(channel.chatId, user.id, false, limit, { preview: true });
  if (!result) return Response.json({ error: "Канал не найден" }, { status: 404 });
  return Response.json({ channel, messages: result.messages, total: result.total, pinned: result.pinned });
}
