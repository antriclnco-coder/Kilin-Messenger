import { touchLastSeen, getUserFromRequest } from "@/lib/auth";
import { createDm, createGroup, listChats, skippedReason } from "@/lib/chat-store";

export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }
  await touchLastSeen(user.id);

  // Папки — в том же ответе: список и его разбивка всегда согласованы.
  // system=1 — клиент знает «Системные уведомления» (старые сборки — нет).
  const includeSystem = new URL(request.url).searchParams.get("system") === "1";
  const { chats, folders } = await listChats(user.id, { includeSystem });
  return Response.json({ chats, folders });
}

export async function POST(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: { username?: string; title?: string; members?: string[] };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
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
