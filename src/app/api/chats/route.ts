import { touchLastSeen, getUserFromRequest } from "@/lib/auth";
import { createDm, createGroup, listChats, skippedReason } from "@/lib/chat-store";
import { createChannel } from "@/lib/channels";
import { langOf } from "@/lib/i18n";
import { hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }
  await touchLastSeen(user.id);

  // Папки — в том же ответе: список и его разбивка всегда согласованы.
  // system=1 — клиент знает «Системные уведомления» (старые сборки — нет).
  // channels=1 — клиент знает каналы (старые сборки — нет, им они не отдаются).
  const params = new URL(request.url).searchParams;
  const includeSystem = params.get("system") === "1";
  const includeChannels = params.get("channels") === "1";
  const { chats, folders } = await listChats(user.id, { includeSystem, includeChannels, lang: langOf(request) });
  return Response.json({ chats, folders });
}

export async function POST(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: {
    kind?: string;
    username?: string | null;
    title?: string;
    members?: string[];
    description?: string;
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

  // { kind: "channel", title, description?, username?, ... } — канал (username — публичное имя).
  if (body.kind === "channel") {
    const limited = await hitRateLimit(`channel-create:${user.id}`, 10, 60 * 60);
    if (!limited.ok) return tooManyAttempts(limited.retryAfter);
    if (
      typeof body.title !== "string" ||
      (body.description !== undefined && typeof body.description !== "string") ||
      (body.username != null && typeof body.username !== "string")
    ) {
      return Response.json({ error: "Некорректный запрос" }, { status: 400 });
    }
    const result = await createChannel(user.id, {
      title: body.title,
      description: body.description,
      username: body.username,
      avatar: body.avatar,
      emoji: body.emoji,
      color: body.color,
      gradient: body.gradient,
    });
    if (!result.ok) return Response.json({ error: result.reason }, { status: 400 });
    return Response.json({ ok: true, chatId: result.chatId });
  }

  // { username } — личный чат, { title, members } — группа.
  if (body.title !== undefined || Array.isArray(body.members)) {
    const result = await createGroup(user.id, body.title ?? "", body.members ?? []);
    if (!result.ok) {
      return Response.json({ error: result.reason }, { status: 400 });
    }
    // skipped — кого не добавили: запретили приглашать себя в группы.
    return Response.json({
      ok: true,
      chatId: result.chatId,
      skipped: result.skipped,
      ...(result.skipped.length > 0 ? { notice: skippedReason(result.skipped) } : {}),
    });
  }

  const result = await createDm(user.id, body.username ?? "");
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  return Response.json({ ok: true, chatId: result.chatId });
}
