import { getUserFromRequest } from "@/lib/auth";
import { announceMessage } from "@/lib/announce";
import { forwardMessage } from "@/lib/chat-store";
import { pushToUser } from "@/lib/push";
import { scheduleAssistantReply } from "@/lib/assistant";
import { assistantChatId } from "@/lib/support";

type Ctx = { params: Promise<{ id: string; messageId: string }> };

// Пересылка сообщения из этого чата в другой: body { chatId: целевой чат }.
export async function POST(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: { chatId?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  if (typeof body.chatId !== "string") {
    return Response.json({ error: "Не указан чат" }, { status: 400 });
  }

  const { id, messageId } = await ctx.params;
  const result = await forwardMessage(user.id, id, messageId, body.chatId);
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }

  // Переслали Kilin — он разберёт пересланное.
  if (body.chatId === assistantChatId(user.id)) {
    scheduleAssistantReply(body.chatId, user.id);
    return Response.json({ ok: true, chatId: body.chatId });
  }

  // Переслали в канал: обычное уведомление от имени канала, порциями.
  if (result.channelTitle) {
    void announceMessage({
      chatId: body.chatId,
      messageId: result.messageId,
      senderId: user.id,
      senderUsername: user.username,
      text: "Пересланное сообщение",
      attachment: null,
      groupTitle: null,
      channelTitle: result.channelTitle,
      assistantChat: false,
      recipients: result.recipients,
    });
    return Response.json({ ok: true, chatId: body.chatId });
  }

  // Push получателям целевого чата (мьют персональный — пропускаем).
  void Promise.all(
    result.recipients
      .filter((r) => !r.muted)
      .map((recipient) =>
        pushToUser(recipient.id, {
          title: user.username ? `@${user.username}` : "Новое сообщение",
          body: "Пересланное сообщение",
          chatId: body.chatId,
          tag: `kilin-${body.chatId}`,
        }),
      ),
  ).catch(() => {
    // Push не критичен: сообщение уже сохранено.
  });

  return Response.json({ ok: true, chatId: body.chatId });
}
