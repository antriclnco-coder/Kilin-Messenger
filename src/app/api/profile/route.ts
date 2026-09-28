import { deleteAccount, getUserFromRequest, needsSetup, updateProfile } from "@/lib/auth";
import { hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";
import { groupInvitePolicyOf, isGroupInvitePolicy, setGroupInvitePolicy } from "@/lib/group-extras";
import { privacyOf, readPrivacyPatch, setPrivacy } from "@/lib/privacy";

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
      // Кто может добавлять в группы: everyone | contacts | nobody.
      groupInvites: groupInvitePolicyOf(user.id),
      // Приватность: lastSeen и calls — everyone | contacts | nobody;
      // accountTtlMonths — 0 (не удалять), 1, 3, 6 или 12.
      privacy: privacyOf(user.id),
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
    groupInvites?: string;
    privacy?: unknown;
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  if (!body || typeof body !== "object") {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  if (body.groupInvites !== undefined && !isGroupInvitePolicy(body.groupInvites)) {
    return Response.json({ error: "Неизвестная настройка приглашений в группы" }, { status: 400 });
  }

  const privacy = body.privacy === undefined ? null : readPrivacyPatch(body.privacy);
  if (privacy && !privacy.ok) {
    return Response.json({ error: privacy.reason }, { status: 400 });
  }

  const { groupInvites, privacy: _privacy, ...patch } = body;
  void _privacy;
  const result = await updateProfile(user.id, patch);
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  if (isGroupInvitePolicy(groupInvites)) setGroupInvitePolicy(user.id, groupInvites);
  if (privacy?.ok) setPrivacy(user.id, privacy.patch);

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
  return Response.json({ ok: true });
}
