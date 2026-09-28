import { getUserFromRequest } from "@/lib/auth";
import { searchAllChats } from "@/lib/group-extras";
import { hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

// Поиск сообщений сразу по всем чатам пользователя: ?q=текст (от 2 символов).
export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  // Поиск идёт по мере ввода и просматривает всю историю — ограничиваем частоту.
  const limited = await hitRateLimit(`global-search:${user.id}`, 60, 60);
  if (!limited.ok) return tooManyAttempts(limited.retryAfter);

  const q = (new URL(request.url).searchParams.get("q") ?? "").slice(0, 100);
  return Response.json({ results: await searchAllChats(user.id, q) });
}
