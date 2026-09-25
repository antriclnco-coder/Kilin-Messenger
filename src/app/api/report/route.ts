import { getUserFromRequest } from "@/lib/auth";
import { createReport } from "@/lib/moderation";
import { hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

// Жалоба на сообщение или пользователя. Уходит админу в телеграм.
export async function POST(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });

  const limited = await hitRateLimit(`report:${user.id}`, 20, 60 * 60);
  if (!limited.ok) return tooManyAttempts(limited.retryAfter);

  let body: { chatId?: string; messageId?: string; username?: string; reason?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  const result = await createReport(user.id, body);
  if (!result.ok) return Response.json({ error: result.reason }, { status: 400 });
  return Response.json({ ok: true });
}
