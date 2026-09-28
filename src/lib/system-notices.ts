import { stmt, write } from "./db";
import { pushToUser } from "./push";
import { addMember, insertChat, insertMessage } from "./rows";
import type { SessionInfo } from "./auth";

/*
  «Системные уведомления» — служебный чат каждого пользователя, как
  «Telegram» с галочкой: входы в аккаунт с новых устройств, завершённые
  сеансы и другие события безопасности. Писать туда нельзя, только читать.

  Чат только для одного человека (`sys:<userId>`), сообщения в нём — от
  служебного отправителя SYSTEM_SENDER_ID (записи пользователя у него нет).
  Старые сборки приложения этот вид чата не знают, поэтому в список он
  попадает, только если клиент попросил (`GET /api/chats?system=1`).
*/

export const SYSTEM_TITLE = "Системные уведомления";
export const SYSTEM_SENDER_ID = "system";
export const SYSTEM_SENDER_NAME = "system";
export const SYSTEM_EMOJI = "🔔";
export const SYSTEM_GRADIENT = 0;

const WELCOME_TEXT =
  "Здесь Kilin сообщает о важном для вашего аккаунта: входах с новых устройств, " +
  "завершённых сеансах и других событиях безопасности.\n\n" +
  "Если увидите вход, который делали не вы, откройте Профиль → Устройства и завершите этот сеанс.";

export function systemChatId(userId: string): string {
  return `sys:${userId}`;
}

export function isSystemChatId(chatId: string): boolean {
  return chatId.startsWith("sys:");
}

function addNotice(userId: string, text: string): string {
  return insertMessage({ chatId: systemChatId(userId), senderId: SYSTEM_SENDER_ID, text }).id;
}

// Внутри write(): заводит чат, если его ещё нет, — с приветствием.
export function ensureSystemChat(userId: string): void {
  const id = systemChatId(userId);
  if (stmt("SELECT 1 FROM chats WHERE id = ?").get(id)) return;
  if (!stmt("SELECT 1 FROM users WHERE id = ?").get(userId)) return;
  insertChat({
    id,
    kind: "system",
    title: null,
    avatar: null,
    emoji: null,
    color: null,
    gradient: null,
    createdBy: null,
    createdAt: Date.now(),
  });
  addMember(id, userId);
  addNotice(userId, WELCOME_TEXT);
}

function postNotice(userId: string, text: string): string | null {
  return write(() => {
    if (!stmt("SELECT 1 FROM users WHERE id = ?").get(userId)) return null;
    ensureSystemChat(userId);
    return addNotice(userId, text);
  });
}

// Уведомление в чат и push на устройства пользователя. Ошибки не мешают
// основному действию (вход, завершение сеанса) — они уже сделаны.
export async function sendSystemNotice(userId: string, text: string, pushBody: string): Promise<void> {
  try {
    const messageId = postNotice(userId, text);
    if (!messageId) return;
    await pushToUser(userId, {
      title: SYSTEM_TITLE,
      body: pushBody,
      chatId: systemChatId(userId),
      tag: `kilin-${systemChatId(userId)}`,
      messageId,
      category: "NOTICE",
    });
  } catch (error) {
    console.error("system notice failed", error);
  }
}

function describeDevice(info: SessionInfo): string {
  return info.device ?? "неизвестное устройство";
}

// Вход в аккаунт: где и с чего вошли.
export function noticeSignIn(userId: string, info: SessionInfo): Promise<void> {
  const lines = ["Новый вход в аккаунт", ""];
  lines.push(`Устройство: ${describeDevice(info)}`);
  if (info.system) lines.push(`Система: ${info.system}`);
  if (info.app) lines.push(`Приложение: ${info.app}`);
  if (info.ip) lines.push(`IP-адрес: ${info.ip}`);
  lines.push(
    "",
    "Если это были не вы, откройте Профиль → Устройства и завершите этот сеанс.",
  );
  return sendSystemNotice(userId, lines.join("\n"), `Новый вход: ${describeDevice(info)}`);
}

// Сеансы завершили с другого устройства.
export function noticeSessionsTerminated(userId: string, devices: string[], by: SessionInfo): Promise<void> {
  if (devices.length === 0) return Promise.resolve();
  const title = devices.length === 1 ? "Сеанс завершён" : `Завершено сеансов: ${devices.length}`;
  const lines = [title, ""];
  for (const device of devices.slice(0, 10)) lines.push(`• ${device}`);
  if (devices.length > 10) lines.push(`• и ещё ${devices.length - 10}`);
  lines.push("", `С устройства: ${describeDevice(by)}`);
  return sendSystemNotice(userId, lines.join("\n"), title);
}
