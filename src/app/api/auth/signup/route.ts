import {
  createSession,
  sessionInfoFromRequest,
  createUser,
} from "@/lib/auth";
import { clientIp, hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL = 254; // предел адреса по RFC 5321
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 256; // пароль длиннее — только лишняя нагрузка на scrypt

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

  if (!EMAIL_PATTERN.test(email) || email.length > MAX_EMAIL) {
    return Response.json(
      { error: "Введите корректный адрес почты" },
      { status: 400 },
    );
  }
  if (password.length < MIN_PASSWORD) {
    return Response.json(
      { error: `Пароль должен быть не короче ${MIN_PASSWORD} символов` },
      { status: 400 },
    );
  }
  if (password.length > MAX_PASSWORD) {
    return Response.json(
      { error: `Пароль должен быть не длиннее ${MAX_PASSWORD} символов` },
      { status: 400 },
    );
  }

  // Массовая регистрация: не больше 5 аккаунтов в час с одного адреса.
  const verdict = await hitRateLimit(`signup:ip:${clientIp(request)}`, 5, 60 * 60);
  if (!verdict.ok) return tooManyAttempts(verdict.retryAfter);

  const user = await createUser(email, password);
  if (!user) {
    return Response.json(
      { error: "Аккаунт с такой почтой уже существует" },
      { status: 409 },
    );
  }

  const token = await createSession(user.id, sessionInfoFromRequest(request));
  // `session` — токен для заголовка Authorization: Bearer.
  return Response.json({ ok: true, needsUsername: true, session: token });
}
