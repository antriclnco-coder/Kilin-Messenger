import type { Attachment } from "./db";
import { pushToUser } from "./push";
import { sendToAdmin } from "./telegram";

/*
  Что делать после появления нового сообщения: push получателям (кроме тех,
  кто выключил уведомления чата) и пересылка админу, если написали в поддержку.
  Зовут и отправка сообщения, и доставка отложенных.
*/

export type NewMessageAnnouncement = {
  chatId: string;
  messageId: string;
  senderUsername: string | null;
  senderId: string;
  text: string;
  attachment: Pick<Attachment, "kind" | "name"> | null;
  groupTitle: string | null;
  supportChat: boolean;
  recipients: { id: string; username: string | null; muted: boolean }[];
};

function attachmentPreview(kind: Attachment["kind"] | undefined): string {
  if (kind === "video") return "🎥 Видео";
  if (kind === "audio") return "🎤 Голосовое сообщение";
  if (kind === "image") return "📷 Фото";
  return "";
}

export async function announceMessage(message: NewMessageAnnouncement): Promise<void> {
  const preview = attachmentPreview(message.attachment?.kind) || message.text.trim() || "(пусто)";
  const title = message.senderUsername ? `@${message.senderUsername}` : "Новое сообщение";

  const pushes = Promise.all(
    message.recipients
      .filter((recipient) => !recipient.muted)
      .map((recipient) =>
        pushToUser(recipient.id, {
          title,
          body: preview,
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

  const support = message.supportChat
    ? sendToAdmin(
        [
          "💬 Сообщение в поддержку Kilin",
          `От: @${message.senderUsername ?? message.senderId}`,
          message.attachment?.name ? `(вложение: ${message.attachment.name})` : null,
          "",
          [message.text.trim(), attachmentPreview(message.attachment?.kind)].filter(Boolean).join("\n") ||
            "(пусто)",
        ]
          .filter((line) => line !== null)
          .join("\n"),
      ).catch(() => undefined)
    : Promise.resolve();

  await Promise.all([pushes, support]);
}
