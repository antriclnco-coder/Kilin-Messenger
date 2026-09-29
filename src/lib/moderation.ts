import { randomBytes } from "node:crypto";
import { channelMeta, isPublicChannel } from "./channels";
import { stmt, write } from "./db";
import { chatById, isMember, messageIn, normalizeUsername, userById, userByUsername } from "./rows";
import { SUPPORT_USER_ID } from "./support";
import { sendToAdmin } from "./telegram";

/*
  Блокировки и жалобы — требования App Store к приложениям с контентом
  пользователей (App Review Guidelines 1.2).

  Блокировка односторонняя: заблокированный не может писать в личку
  и звонить тому, кто его заблокировал. В группу друг друга добавить
  нельзя (group-extras.ts), в общих группах переписка не ограничивается.
*/

function blocked(userId: string, blockedId: string): boolean {
  return stmt("SELECT 1 FROM blocks WHERE user_id = ? AND blocked_id = ?").get(userId, blockedId) !== undefined;
}

// Кто-то из пары заблокировал другого.
export function isBlockedBetween(a: string, b: string): boolean {
  return blocked(a, b) || blocked(b, a);
}

// Причина отказа для личного чата или null, если писать можно.
export function blockReason(senderId: string, recipientId: string): string | null {
  if (blocked(senderId, recipientId)) return "Вы заблокировали этого пользователя";
  if (blocked(recipientId, senderId)) return "Пользователь ограничил вам сообщения";
  return null;
}

export async function listBlocked(userId: string): Promise<string[]> {
  const rows = stmt(`
    SELECT u.username FROM blocks b JOIN users u ON u.id = b.blocked_id
    WHERE b.user_id = ? AND u.username IS NOT NULL ORDER BY b.created_at`).all(userId) as { username: string }[];
  return rows.map((r) => r.username);
}

export async function setBlocked(
  userId: string,
  username: string,
  value: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const target = userByUsername(normalizeUsername(username));
  if (!target) return { ok: false, reason: "Пользователь не найден" };
  if (target.id === userId) return { ok: false, reason: "Нельзя заблокировать себя" };
  if (target.id === SUPPORT_USER_ID) return { ok: false, reason: "Kilin заблокировать нельзя" };

  write(() => {
    if (value) {
      stmt("INSERT OR IGNORE INTO blocks (user_id, blocked_id, created_at) VALUES (?, ?, ?)").run(userId, target.id, Date.now());
    } else {
      stmt("DELETE FROM blocks WHERE user_id = ? AND blocked_id = ?").run(userId, target.id);
    }
  });
  return { ok: true };
}

const MAX_REASON = 500;

export async function createReport(
  reporterId: string,
  input: { chatId?: string | null; messageId?: string | null; username?: string | null; reason?: string },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const reason = (input.reason ?? "").trim().slice(0, MAX_REASON);
  if (!reason) return { ok: false, reason: "Укажите причину жалобы" };

  const reporter = userById(reporterId);
  const chat = input.chatId ? chatById(input.chatId) : null;
  // Жаловаться можно и на публичный канал, не подписываясь на него.
  if (input.chatId && (!chat || (!isMember(chat.id, reporterId) && !isPublicChannel(chat.id)))) {
    return { ok: false, reason: "Чат не найден" };
  }
  const channel = chat?.kind === "channel" ? channelMeta(chat.id) : null;
  const message = chat && input.messageId ? messageIn(chat.id, input.messageId) : null;
  const normalized = normalizeUsername(input.username ?? "");
  // Жалоба на канал целиком (без поста) адресована его владельцу.
  const target = normalized
    ? userByUsername(normalized)
    : message
      ? userById(message.senderId)
      : channel && chat?.createdBy
        ? userById(chat.createdBy)
        : null;

  write(() => {
    stmt(`
      INSERT INTO reports (id, reporter_id, chat_id, message_id, target_user_id, reason, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      randomBytes(8).toString("hex"),
      reporterId,
      chat?.id ?? null,
      message?.id ?? null,
      target?.id ?? null,
      reason,
      Date.now(),
    );
  });

  // Модерация отвечает в течение суток — админ узнаёт сразу, в телеграме.
  void sendToAdmin(
    [
      "🚩 Жалоба в Kilin",
      `От: @${reporter?.username ?? reporterId}`,
      target ? `На: @${target.username ?? target.id}` : null,
      chat ? `Чат: ${chat.id}` : null,
      channel ? `Канал: ${chat?.title ?? ""}${channel.username ? ` (@${channel.username})` : ""}` : null,
      `Причина: ${reason}`,
      message ? `\nСообщение:\n${message.text || "(вложение)"}` : null,
    ]
      .filter((line) => line !== null)
      .join("\n"),
  );
  return { ok: true };
}
