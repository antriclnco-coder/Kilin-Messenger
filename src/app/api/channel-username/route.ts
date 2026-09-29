import { getUserFromRequest } from "@/lib/auth";
import { channelUsernameStatus } from "@/lib/channels";
import { hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

// Свободно ли имя канала: ?username=имя[&chatId=свой канал при смене имени].
export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });
  const limited = await hitRateLimit(`channel-username:${user.id}`, 60, 60);
  if (!limited.ok) return tooManyAttempts(limited.retryAfter);

  const params = new URL(request.url).searchParams;
  const status = await channelUsernameStatus((params.get("username") ?? "").slice(0, 64), params.get("chatId"));
  return Response.json(status);
}
