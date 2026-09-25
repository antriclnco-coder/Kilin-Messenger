import { randomBytes } from "node:crypto";
import { loadDb, saveDb, transaction, type Db } from "./db";
import { SUPPORT_USER_ID } from "./support";
import { sendToAdmin } from "./telegram";

/*
  Блокировки и жалобы — требования App Store к приложениям с контентом
  пользователей (App Review Guidelines 1.2).

  Блокировка односторонняя: заблокированный не может писать в личку
  и звонить тому, кто его заблокировал. Группы не затрагиваются.
*/

// Кто-то из пары заблокировал другого.
export function isBlockedBetween(db: Db, a: string, b: string): boolean {
  return (db.blocks ?? []).some(
    (r) => (r.userId === a && r.blockedId === b) || (r.userId === b && r.blockedId === a),
  );
}

// Причина отказа для личного чата или null, если писать можно.
export function blockReason(db: Db, senderId: string, recipientId: string): string | null {
  const blocks = db.blocks ?? [];
  if (blocks.some((r) => r.userId === senderId && r.blockedId === recipientId)) {
    return "Вы заблокировали этого пользователя";
  }
  if (blocks.some((r) => r.userId === recipientId && r.blockedId === senderId)) {
    return "Пользователь ограничил вам сообщения";
  }
  return null;
}

export async function listBlocked(userId: string): Promise<string[]> {
  const db = await loadDb();
  const usernameById = new Map(db.users.map((u) => [u.id, u.username]));
  return (db.blocks ?? [])
    .filter((r) => r.userId === userId)
    .map((r) => usernameById.get(r.blockedId))
    .filter((name): name is string => typeof name === "string");
}

export const setBlocked = transaction(async function setBlocked(
  userId: string,
  username: string,
  blocked: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const normalized = username.trim().toLowerCase().replace(/^@/, "");
  const db = await loadDb();
  const target = db.users.find((u) => u.username === normalized);
  if (!target) return { ok: false, reason: "Пользователь не найден" };
  if (target.id === userId) return { ok: false, reason: "Нельзя заблокировать себя" };
  if (target.id === SUPPORT_USER_ID) return { ok: false, reason: "Поддержку заблокировать нельзя" };

  const rest = (db.blocks ?? []).filter((r) => !(r.userId === userId && r.blockedId === target.id));
  db.blocks = blocked ? [...rest, { userId, blockedId: target.id, createdAt: Date.now() }] : rest;
  await saveDb(db);
  return { ok: true };
});

const MAX_REASON = 500;

export const createReport = transaction(async function createReport(
  reporterId: string,
  input: { chatId?: string | null; messageId?: string | null; username?: string | null; reason?: string },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const reason = (input.reason ?? "").trim().slice(0, MAX_REASON);
  if (!reason) return { ok: false, reason: "Укажите причину жалобы" };

  const db = await loadDb();
  const reporter = db.users.find((u) => u.id === reporterId);
  const chat = input.chatId ? db.chats.find((c) => c.id === input.chatId) : undefined;
  if (input.chatId && (!chat || !chat.members.includes(reporterId))) {
    return { ok: false, reason: "Чат не найден" };
  }
  const message =
    chat && input.messageId
      ? db.messages.find((m) => m.id === input.messageId && m.chatId === chat.id)
      : undefined;
  const normalized = (input.username ?? "").trim().toLowerCase().replace(/^@/, "");
  const target = normalized
    ? db.users.find((u) => u.username === normalized)
    : message
      ? db.users.find((u) => u.id === message.senderId)
      : undefined;

  db.reports = [
    ...(db.reports ?? []),
    {
      id: randomBytes(8).toString("hex"),
      reporterId,
      chatId: chat?.id ?? null,
      messageId: message?.id ?? null,
      targetUserId: target?.id ?? null,
      reason,
      createdAt: Date.now(),
    },
  ];
  await saveDb(db);

  // Модерация отвечает в течение суток — админ узнаёт сразу, в телеграме.
  void sendToAdmin(
    [
      "🚩 Жалоба в Kilin",
      `От: @${reporter?.username ?? reporterId}`,
      target ? `На: @${target.username ?? target.id}` : null,
      chat ? `Чат: ${chat.id}` : null,
      `Причина: ${reason}`,
      message ? `\nСообщение:\n${message.text || "(вложение)"}` : null,
    ]
      .filter((line) => line !== null)
      .join("\n"),
  );
  return { ok: true };
});
