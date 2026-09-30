import { touchLastSeen, getUserFromRequest } from "@/lib/auth";
import { announceMessage } from "@/lib/announce";
import { getChatMessages, sendMessage } from "@/lib/chat-store";
import {
  ASSISTANT_ALBUM_DELAY_MS,
  ASSISTANT_DELAY_MS,
  rememberLanguage,
  rememberTimeZone,
  scheduleAssistantReply,
} from "@/lib/assistant";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }
  await touchLastSeen(user.id);

  const { id } = await ctx.params;
  const params = new URL(request.url).searchParams;
  const markRead = params.get("read") === "1";
  // limit — только последние N сообщений (iOS-клиент не тянет всю историю).
  const limit = Number(params.get("limit"));
  // compact=1 — без фото-аватарок в сообщениях (их шлют в каждом из N сообщений).
  const compact = params.get("compact") === "1";
  const result = await getChatMessages(id, user.id, markRead, Number.isInteger(limit) && limit > 0 ? limit : undefined, {
    compact,
  });
  if (!result) {
    return Response.json({ error: "Чат не найден" }, { status: 404 });
  }
  return Response.json({
    messages: result.messages,
    typing: result.typing,
    typingActivity: result.typingActivity,
    total: result.total,
    pinned: result.pinned,
    scheduled: result.scheduled,
  });
}

export async function POST(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: {
    text?: string;
    replyTo?: string;
    attachment?: {
      kind: "image" | "video" | "audio";
      dataUrl: string;
      name: string;
      width?: number;
      height?: number;
      round?: boolean; // видеосообщение («кружок»), только для video
    } | null;
    // id сообщения на стороне клиента: повтор после обрыва связи не создаёт дубль.
    clientId?: string;
    // Время отправки (мс): в будущем — сообщение станет отложенным.
    sendAt?: number;
    // Общий id фото/видео, отправленных одним альбомом.
    albumId?: string;
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const { id } = await ctx.params;
  const result = await sendMessage(
    id,
    user.id,
    body.text ?? "",
    body.replyTo,
    body.attachment ?? null,
    null,
    { clientId: body.clientId, sendAt: body.sendAt, albumId: body.albumId },
  );
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  if (result.kind === "scheduled") {
    return Response.json({ ok: true, scheduledId: result.scheduledId, sendAt: result.sendAt });
  }

  // Написали Kilin — он ответит (фото альбома ждём все, ответ — один на всё).
  if (!result.duplicate && result.assistantChat) {
    rememberTimeZone(user.id, request.headers.get("x-kilin-timezone"));
    rememberLanguage(user.id, request.headers.get("accept-language"));
    scheduleAssistantReply(id, user.id, body.albumId ? ASSISTANT_ALBUM_DELAY_MS : ASSISTANT_DELAY_MS);
  }

  // Push не должен тормозить ответ клиенту. У альбома уведомление одно — по первому фото.
  if (!result.duplicate && !result.albumFollowUp) {
    void announceMessage({
      chatId: id,
      messageId: result.messageId,
      senderId: user.id,
      senderUsername: user.username,
      text: body.text ?? "",
      attachment: body.attachment
        ? { kind: body.attachment.kind, name: body.attachment.name, round: body.attachment.round === true }
        : null,
      groupTitle: result.groupTitle,
      channelTitle: result.channelTitle,
      assistantChat: result.assistantChat,
      recipients: result.recipients,
    });
  }

  return Response.json({ ok: true, id: result.messageId });
}
