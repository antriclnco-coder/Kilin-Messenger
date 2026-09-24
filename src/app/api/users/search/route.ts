import { getUserFromRequest } from "@/lib/auth";
import { searchUsers } from "@/lib/chat-store";
import { hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

// Поиск людей по имени — для строки поиска и окна «Новый чат».
export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  // Поиск идёт по мере ввода, но перебирать им всю базу имён не даём.
  const limited = await hitRateLimit(`user-search:${user.id}`, 120, 60);
  if (!limited.ok) return tooManyAttempts(limited.retryAfter);

  const q = new URL(request.url).searchParams.get("q") ?? "";
  return Response.json({ users: await searchUsers(user.id, q) });
}
