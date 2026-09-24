import { cookies } from "next/headers";
import { getUserByUsername, getUserFromRequest } from "@/lib/auth";
import { isOnline } from "@/lib/chat-store";

// Профиль любого пользователя для попапа в чате.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ username: string }> },
) {
  const { username } = await params;
  const cookieStore = await cookies();
  const me = await getUserFromRequest(request);
  if (!me) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  const user = await getUserByUsername(username);
  if (!user) {
    return Response.json({ error: "Пользователь не найден" }, { status: 404 });
  }

  return Response.json({
    own: user.id === me.id,
    profile: {
      username: user.username ?? username,
      bio: user.bio,
      avatar: user.avatar,
      emoji: user.emoji,
      color: user.color,
      gradient: user.gradient,
      memberSince: user.createdAt,
      online: isOnline(user.lastSeenAt),
      lastSeenAt: user.lastSeenAt || null,
    },
  });
}
