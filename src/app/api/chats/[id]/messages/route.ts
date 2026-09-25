import { touchLastSeen, getUserFromRequest } from "@/lib/auth";
import { getChatMessages, sendMessage } from "@/lib/chat-store";
import { sendToAdmin } from "@/lib/telegram";
import { pushToUser } from "@/lib/push";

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
  const result = await getChatMessages(id, user.id, markRead);
  if (!result) {
    return Response.json({ error: "Чат не найден" }, { status: 404 });
  }
  const messages =
    Number.isInteger(limit) && limit > 0 ? result.messages.slice(-limit) : result.messages;
  return Response.json({ messages, typing: result.typing, total: result.messages.length });
}

export async function POST(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: {
    text?: string;
    replyTo?: string;
    attachment?: { kind: "image" | "video" | "audio"; dataUrl: string; name: string } | null;
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const { id } = await ctx.params;
  const result = await sendMessage(id, user.id, body.text ?? "", body.replyTo, body.attachment ?? null);
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }

  // Web push остальным участникам: push не должен тормозить ответ клиенту.
  // Чат с личным мьютом получателя — без push.
  if (result.ok) {
    const preview =
      body.attachment?.kind === "video"
        ? "🎥 Видео"
        : body.attachment?.kind === "audio"
          ? "🎤 Голосовое сообщение"
          : body.attachment
            ? "📷 Фото"
            : body.text?.trim() || "(пусто)";
    const senderName = user.username ? `@${user.username}` : "Новое сообщение";
    const group = result.groupTitle;
    void Promise.all(
      result.recipients
        .filter((recipient) => !recipient.muted)
        .map((recipient) =>
          pushToUser(recipient.id, {
            title: senderName,
            body: preview,
            chatId: id,
            tag: `kilin-${id}`,
            messageId: result.messageId,
            sender: user.username ?? undefined,
            group,
          }),
        ),
    ).catch(() => {
      // Push не критичен: сообщение уже сохранено.
    });
  }

  // Сообщение в поддержку — пересылаем админу в телеграм, не тормозим ответ.
  if (result.supportChat) {
    const attachmentNote =
      body.attachment?.kind === "video"
        ? "🎥 Видео"
        : body.attachment?.kind === "audio"
          ? "🎤 Голосовое сообщение"
          : body.attachment
            ? "📷 Фото"
            : "";
    void sendToAdmin(
      [
        "💬 Сообщение в поддержку Kilin",
        `От: @${user.username ?? user.id}`,
        body.attachment?.name ? `(вложение: ${body.attachment.name})` : null,
        "",
        [body.text?.trim(), attachmentNote].filter(Boolean).join("\n") || "(пусто)",
      ]
        .filter((line) => line !== null)
        .join("\n"),
    );
  }

  return Response.json({ ok: true, id: result.messageId });
}
