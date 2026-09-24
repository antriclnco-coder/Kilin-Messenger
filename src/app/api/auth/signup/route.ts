import { cookies } from "next/headers";
import {
  createSession,
  createUser,
  SESSION_COOKIE,
  SESSION_TTL_MS,
} from "@/lib/auth";
import { clientIp, hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;

export async function POST(request: Request) {
  let body: { email?: string; password?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const email = (body.email ?? "").trim();
  const password = body.password ?? "";

  if (!EMAIL_PATTERN.test(email)) {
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

  const token = await createSession(user.id);
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_MS / 1000,
  });

  // `session` — для нативного приложения (оно не видит HttpOnly Set-Cookie).
  return Response.json({ ok: true, needsUsername: true, session: token });
}
