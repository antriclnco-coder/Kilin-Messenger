import type { Attachment } from "./db";
import { pushToUser } from "./push";

/*
  Что делать после появления нового сообщения: push получателям (кроме тех,
  кто выключил уведомления чата). Зовут и отправка сообщения, и доставка
  отложенных. Сообщения в чат с Kilin никуда не пересылаются — на них
  отвечает нейросеть (см. assistant.ts), разговор остаётся приватным.
*/

export type NewMessageAnnouncement = {
  chatId: string;
  messageId: string;
  senderUsername: string | null;
  senderId: string;
  text: string;
  attachment: Pick<Attachment, "kind" | "name" | "round"> | null;
  groupTitle: string | null;
  // Пост канала: уведомление приходит от имени канала.
  channelTitle?: string | null;
  // Сообщение пользователя в чат с Kilin: push самому Kilin не нужен.
  assistantChat: boolean;
  // mentioned — упомянут по @логину в группе: push даже при выключенном звуке.
  recipients: { id: string; username: string | null; muted: boolean; mentioned?: boolean }[];
};

function attachmentPreview(attachment: NewMessageAnnouncement["attachment"]): string {
  const kind = attachment?.kind;
  if (kind === "video") return attachment?.round ? "📹 Видеосообщение" : "🎥 Видео";
  if (kind === "audio") return "🎤 Голосовое сообщение";
  if (kind === "image") return "📷 Фото";
  return "";
}

// Подписчиков у канала тысячи: уведомления уходят порциями, а не разом.
const PUSH_BATCH = 100;

export async function announceMessage(message: NewMessageAnnouncement): Promise<void> {
  if (message.assistantChat) return;
  const text = message.text.trim();
  // Длинное сообщение в уведомлении — только начало (у APNs предел полезной нагрузки 4 КБ).
  const preview = attachmentPreview(message.attachment) || (text.length > 200 ? `${text.slice(0, 200)}…` : text) || "(пусто)";
  const channel = message.channelTitle ?? null;
  const title = channel ?? (message.senderUsername ? `@${message.senderUsername}` : "Новое сообщение");
  const targets = message.recipients.filter((recipient) => !recipient.muted || recipient.mentioned);

  for (let start = 0; start < targets.length; start += PUSH_BATCH) {
    await Promise.all(
      targets.slice(start, start + PUSH_BATCH).map((recipient) =>
        pushToUser(recipient.id, {
          title,
          body: recipient.mentioned ? `Упомянул(а) вас: ${preview}` : preview,
          chatId: message.chatId,
          tag: `kilin-${message.chatId}`,
          messageId: message.messageId,
          // У канала нет отправителя-человека: аватарку и имя берёт заголовок.
          sender: channel ? undefined : (message.senderUsername ?? undefined),
          group: channel ? null : message.groupTitle,
        }),
      ),
    ).catch(() => {
      // Push не критичен: сообщение уже сохранено.
    });
  }
}
