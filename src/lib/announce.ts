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

export async function announceMessage(message: NewMessageAnnouncement): Promise<void> {
  if (message.assistantChat) return;
  const preview = attachmentPreview(message.attachment) || message.text.trim() || "(пусто)";
  const title = message.senderUsername ? `@${message.senderUsername}` : "Новое сообщение";

  await Promise.all(
    message.recipients
      .filter((recipient) => !recipient.muted || recipient.mentioned)
      .map((recipient) =>
        pushToUser(recipient.id, {
          title,
          body: recipient.mentioned ? `Упомянул(а) вас: ${preview}` : preview,
          chatId: message.chatId,
          tag: `kilin-${message.chatId}`,
          messageId: message.messageId,
          sender: message.senderUsername ?? undefined,
          group: message.groupTitle,
        }),
      ),
  ).catch(() => {
    // Push не критичен: сообщение уже сохранено.
  });
}
