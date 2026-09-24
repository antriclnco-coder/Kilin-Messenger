import { cookies } from "next/headers";
import { updateProfile, getUserFromRequest } from "@/lib/auth";

export async function GET(request: Request) {
  const cookieStore = await cookies();
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  return Response.json({
    profile: {
      username: user.username,
      bio: user.bio,
      avatar: user.avatar,
      emoji: user.emoji,
      color: user.color,
      gradient: user.gradient,
    },
  });
}

export async function POST(request: Request) {
  const cookieStore = await cookies();
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: {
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
