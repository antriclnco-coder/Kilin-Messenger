import { cookies } from "next/headers";
import {
  createSession,
  needsSetup,
  SESSION_COOKIE,
  SESSION_TTL_MS,
  verifyUser,
} from "@/lib/auth";
import { clientIp, hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

export async function POST(request: Request) {
  let body: { email?: string; password?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const email = (body.email ?? "").trim();
  const password = body.password ?? "";

  // Перебор паролей: 10 попыток на почту и 30 на адрес за 15 минут.
  const window = 15 * 60;
  for (const [key, limit] of [
    [`signin:email:${email.toLowerCase()}`, 10],
    [`signin:ip:${clientIp(request)}`, 30],
  ] as const) {
    const verdict = await hitRateLimit(key, limit, window);
    if (!verdict.ok) return tooManyAttempts(verdict.retryAfter);
  }

  const user = await verifyUser(email, password);
  if (!user) {
    return Response.json(
      { error: "Неверная почта или пароль" },
      { status: 401 },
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
  return Response.json({
    ok: true,
    needsUsername: needsSetup(user),
    session: token,
  });
}
