import { getUserFromRequest } from "@/lib/auth";
import { searchChannels } from "@/lib/channels";
import { hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

// Поиск публичных каналов по имени, названию и описанию: ?q=текст (от 2 символов).
export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });
  const limited = await hitRateLimit(`channel-search:${user.id}`, 60, 60);
  if (!limited.ok) return tooManyAttempts(limited.retryAfter);

  const q = (new URL(request.url).searchParams.get("q") ?? "").slice(0, 64);
  return Response.json({ channels: await searchChannels(user.id, q) });
}
