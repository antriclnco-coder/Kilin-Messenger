import {
  createSession,
  sessionInfoFromRequest,
  needsSetup,
  verifyUser,
} from "@/lib/auth";
import { langOf } from "@/lib/i18n";
import { clientIp, hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";
import { noticeSignIn } from "@/lib/system-notices";
import { after } from "next/server";

export async function POST(request: Request) {
  let body: { email?: string; password?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  // Открытый маршрут: поле не той формы — это «неверные данные», а не падение сервера.
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";

  // Перебор паролей: 10 попыток на почту и 30 на адрес за 15 минут.
  const window = 15 * 60;
  for (const [key, limit] of [
    [`signin:email:${email.toLowerCase()}`, 10],
    [`signin:ip:${clientIp(request)}`, 30],
  ] as const) {
    const verdict = await hitRateLimit(key, limit, window);
    if (!verdict.ok) return tooManyAttempts(verdict.retryAfter);
  }

  // Сверхдлинный «пароль» заведомо неверный — не гоняем его через scrypt.
  const user = password.length <= 1024 ? await verifyUser(email, password) : null;
  if (!user) {
    return Response.json(
      { error: "Неверная почта или пароль" },
      { status: 401 },
    );
  }

  const info = sessionInfoFromRequest(request);
  const token = await createSession(user.id, info);
  // «Новый вход» — в «Системные уведомления» и push на остальные устройства.
  const lang = langOf(request);
  after(() => noticeSignIn(user.id, info, lang));
  // `session` — токен для заголовка Authorization: Bearer.
  return Response.json({
    ok: true,
    needsUsername: needsSetup(user),
    session: token,
  });
}
