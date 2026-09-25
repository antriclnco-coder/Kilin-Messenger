import { cookies } from "next/headers";
import { deleteAccount, getUserFromRequest, needsSetup, SESSION_COOKIE, updateProfile } from "@/lib/auth";
import { hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  return Response.json({
    profile: {
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
      phone: user.phone,
      needsSetup: needsSetup(user),
      bio: user.bio,
      avatar: user.avatar,
      emoji: user.emoji,
      color: user.color,
      gradient: user.gradient,
    },
  });
}

export async function POST(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: {
    firstName?: string;
    lastName?: string;
    phone?: string | null;
    bio?: string;
    avatar?: string | null;
    emoji?: string | null;
    color?: string | null;
    gradient?: number | null;
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const result = await updateProfile(user.id, body);
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }

  return Response.json({ ok: true });
}

// Удаление аккаунта из приложения. Пароль — подтверждение владельца.
export async function DELETE(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  const limited = await hitRateLimit(`delete-account:${user.id}`, 5, 15 * 60);
  if (!limited.ok) return tooManyAttempts(limited.retryAfter);

  let body: { password?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const result = await deleteAccount(user.id, body.password ?? "");
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE);
  return Response.json({ ok: true });
}
