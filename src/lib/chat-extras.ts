import { randomBytes } from "node:crypto";
import { announceMessage, type NewMessageAnnouncement } from "./announce";
import {
  loadDb,
  saveDb,
  transaction,
  type Attachment,
  type Chat,
  type ChatFolder,
  type Db,
  type Message,
  type ScheduledMessage,
  type UserPrefs,
} from "./db";
import { blockReason } from "./moderation";
import { SUPPORT_USER_ID } from "./support";
import { scheduleAssistantReply } from "./assistant";

/*
  Дополнительные возможности чатов: отложенные сообщения, закреплённые
  сообщения, поиск по чату, расшифровки голосовых, закреплённые чаты и папки.
  Общий для веба и iOS серверный контракт — docs/ios-claude-code-prompt.md.
*/

export const MAX_SCHEDULE_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;
// Ближе этого — просто отправляем сразу: «отложить на 5 секунд» бессмысленно.
export const MIN_SCHEDULE_AHEAD_MS = 20_000;
const MAX_SCHEDULED_PER_CHAT = 50;
const MAX_PINNED_MESSAGES = 20;
const MAX_TRANSCRIPT_LENGTH = 4000;
const SEARCH_LIMIT = 50;
const SNIPPET_LENGTH = 160;
export const MAX_PINNED_CHATS = 10;
const MAX_FOLDERS = 10;
const MAX_FOLDER_NAME = 24;
const MAX_FOLDER_CHATS = 200;

function attachmentLabel(attachment: Attachment | null | undefined): string {
  if (!attachment) return "";
  if (attachment.kind === "video") return attachment.round ? "Видеосообщение" : "Видео";
  if (attachment.kind === "audio") return "Голосовое сообщение";
  return "Фото";
}

function snippet(text: string, length = SNIPPET_LENGTH): string {
  return text.length > length ? text.slice(0, length) + "…" : text;
}

function memberChat(db: Db, chatId: string, userId: string): Chat | null {
  const chat = db.chats.find((c) => c.id === chatId);
  return chat && chat.members.includes(userId) ? chat : null;
}

// Получатели нового сообщения: все участники, кроме автора.
export function recipientsOf(db: Db, chat: Chat, senderId: string): NewMessageAnnouncement["recipients"] {
  return chat.members
    .filter((memberId) => memberId !== senderId)
    .map((memberId) => ({
      id: memberId,
      username: db.users.find((u) => u.id === memberId)?.username ?? null,
      muted: (chat.mutedBy ?? []).includes(memberId),
    }));
}

/* ---------- Отложенные сообщения ---------- */

export type ScheduledView = {
  id: string;
  text: string;
  sendAt: number;
  attachment: Attachment["kind"] | null;
  replyTo: string | null;
};

export function scheduledView(m: ScheduledMessage): ScheduledView {
  return {
    id: m.id,
    text: m.text || attachmentLabel(m.attachment),
    sendAt: m.sendAt,
    attachment: m.attachment?.kind ?? null,
    replyTo: m.replyTo ?? null,
  };
}

export function scheduleMessage(
  db: Db,
  chat: Chat,
  senderId: string,
  fields: { text: string; replyTo?: string; attachment: Attachment | null; sendAt: number; clientId?: string },
): { ok: true; scheduled: ScheduledMessage } | { ok: false; reason: string } {
  const scheduled = db.scheduled ?? (db.scheduled = []);
  if (fields.clientId) {
    const existing = scheduled.find((m) => m.senderId === senderId && m.clientId === fields.clientId);
    if (existing) return { ok: true, scheduled: existing };
  }
  if (fields.sendAt - Date.now() > MAX_SCHEDULE_AHEAD_MS) {
    return { ok: false, reason: "Отложить можно не больше чем на год" };
  }
  const mine = scheduled.filter((m) => m.chatId === chat.id && m.senderId === senderId);
  if (mine.length >= MAX_SCHEDULED_PER_CHAT) {
    return { ok: false, reason: `В чате уже ${MAX_SCHEDULED_PER_CHAT} отложенных сообщений` };
  }
  const record: ScheduledMessage = {
    id: randomBytes(10).toString("hex"),
    chatId: chat.id,
    senderId,
    text: fields.text,
    replyTo: fields.replyTo,
    attachment: fields.attachment,
    sendAt: fields.sendAt,
    createdAt: Date.now(),
    clientId: fields.clientId,
  };
  scheduled.push(record);
  return { ok: true, scheduled: record };
}

// Переносит наступившие отложенные сообщения в чаты. Возвращает, о чём
// надо уведомить получателей, — после того как база записана.
export function takeDueScheduled(db: Db, now = Date.now()): NewMessageAnnouncement[] {
  const scheduled = db.scheduled ?? [];
  const due = scheduled.filter((m) => m.sendAt <= now).sort((a, b) => a.sendAt - b.sendAt);
  if (due.length === 0) return [];
  const dueIds = new Set(due.map((m) => m.id));
  db.scheduled = scheduled.filter((m) => !dueIds.has(m.id));

  const announcements: NewMessageAnnouncement[] = [];
  for (const item of due) {
    const chat = db.chats.find((c) => c.id === item.chatId);
    // Автор успел выйти из группы или его заблокировали — сообщение не уходит.
    if (!chat || !chat.members.includes(item.senderId)) continue;
    if (chat.kind === "dm") {
      const other = chat.members.find((id) => id !== item.senderId);
      if (other && blockReason(db, item.senderId, other)) continue;
    }
    const replyTo =
      item.replyTo && db.messages.some((m) => m.id === item.replyTo && m.chatId === chat.id)
        ? item.replyTo
        : undefined;
    const message: Message = {
      id: randomBytes(10).toString("hex"),
      chatId: chat.id,
      senderId: item.senderId,
      text: item.text,
      timestamp: now,
      readBy: [],
      reactions: [],
      replyTo,
      attachment: item.attachment ?? null,
      forwardedFrom: null,
      clientId: item.clientId,
    };
    db.messages.push(message);
    announcements.push({
      chatId: chat.id,
      messageId: message.id,
      senderId: item.senderId,
      senderUsername: db.users.find((u) => u.id === item.senderId)?.username ?? null,
      text: item.text,
      attachment: item.attachment ? { kind: item.attachment.kind, name: item.attachment.name, round: item.attachment.round } : null,
      groupTitle: chat.kind === "group" ? (chat.title ?? "Группа") : null,
      assistantChat: chat.kind === "dm" && chat.members.includes(SUPPORT_USER_ID) && item.senderId !== SUPPORT_USER_ID,
      recipients: recipientsOf(db, chat, item.senderId),
    });
  }
  return announcements;
}

export function announceAll(list: NewMessageAnnouncement[]): void {
  for (const item of list) {
    // Отложенное сообщение для Kilin — тоже вопрос, на который пора ответить.
    if (item.assistantChat) scheduleAssistantReply(item.chatId, item.senderId);
    void announceMessage(item);
  }
}

// Фоновая доставка (instrumentation.ts): база пишется, только если что-то наступило.
export const deliverDueScheduled = transaction(async function deliverDueScheduled(): Promise<number> {
  const db = await loadDb();
  const now = Date.now();
  if (!(db.scheduled ?? []).some((m) => m.sendAt <= now)) return 0;
  const delivered = takeDueScheduled(db, now);
  await saveDb(db);
  announceAll(delivered);
  return delivered.length;
});

export const cancelScheduled = transaction(async function cancelScheduled(
  chatId: string,
  scheduledId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const db = await loadDb();
  const index = (db.scheduled ?? []).findIndex(
    (m) => m.id === scheduledId && m.chatId === chatId && m.senderId === userId,
  );
  if (index < 0) return { ok: false, reason: "Отложенное сообщение не найдено" };
  db.scheduled!.splice(index, 1);
  await saveDb(db);
  return { ok: true };
});

// «Отправить сейчас»: срок переносится на текущий момент и доставка идёт как обычно.
export const sendScheduledNow = transaction(async function sendScheduledNow(
  chatId: string,
  scheduledId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const db = await loadDb();
  const item = (db.scheduled ?? []).find(
    (m) => m.id === scheduledId && m.chatId === chatId && m.senderId === userId,
  );
  if (!item) return { ok: false, reason: "Отложенное сообщение не найдено" };
  item.sendAt = Date.now();
  const delivered = takeDueScheduled(db, item.sendAt);
  await saveDb(db);
  announceAll(delivered);
  return { ok: true };
});

export const rescheduleMessage = transaction(async function rescheduleMessage(
  chatId: string,
  scheduledId: string,
  userId: string,
  sendAt: number,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!Number.isFinite(sendAt) || sendAt - Date.now() < MIN_SCHEDULE_AHEAD_MS) {
    return { ok: false, reason: "Выберите время в будущем" };
  }
  if (sendAt - Date.now() > MAX_SCHEDULE_AHEAD_MS) {
    return { ok: false, reason: "Отложить можно не больше чем на год" };
  }
  const db = await loadDb();
  const item = (db.scheduled ?? []).find(
    (m) => m.id === scheduledId && m.chatId === chatId && m.senderId === userId,
  );
  if (!item) return { ok: false, reason: "Отложенное сообщение не найдено" };
  item.sendAt = sendAt;
  await saveDb(db);
  return { ok: true };
});

/* ---------- Закреплённые сообщения ---------- */

export type PinnedView = {
  id: string;
  text: string;
  sender: string;
  attachment: Attachment["kind"] | null;
  timestamp: number;
};

export function pinnedViews(db: Db, chat: Chat): PinnedView[] {
  const usernameById = new Map(db.users.map((u) => [u.id, u.username]));
  return [...(chat.pinnedMessageIds ?? [])]
    .reverse() // последнее закреплённое — первым
    .map((id) => db.messages.find((m) => m.id === id && m.chatId === chat.id))
    .filter((m): m is Message => !!m)
    .map((m) => ({
      id: m.id,
      text: snippet(m.text || attachmentLabel(m.attachment), 200),
      sender: usernameById.get(m.senderId) ?? "Пользователь",
      attachment: m.attachment?.kind ?? null,
      timestamp: m.timestamp,
    }));
}

// Закрепить может любой участник личного чата; в группе — только админ.
export const setMessagePinned = transaction(async function setMessagePinned(
  chatId: string,
  messageId: string,
  userId: string,
  pinned: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const db = await loadDb();
  const chat = memberChat(db, chatId, userId);
  if (!chat) return { ok: false, reason: "Чат не найден" };
  if (chat.kind === "group" && !(chat.adminIds ?? []).includes(userId)) {
    return { ok: false, reason: "Закреплять в группе может только админ" };
  }
  if (!db.messages.some((m) => m.id === messageId && m.chatId === chatId)) {
    return { ok: false, reason: "Сообщение не найдено" };
  }
  const list = (chat.pinnedMessageIds ?? []).filter((id) => id !== messageId);
  if (pinned) {
    list.push(messageId);
    // Самые старые закрепы уходят, если набралось слишком много.
    while (list.length > MAX_PINNED_MESSAGES) list.shift();
  }
  chat.pinnedMessageIds = list;
  await saveDb(db);
  return { ok: true };
});

/* ---------- Поиск по чату ---------- */

export type SearchHit = {
  id: string;
  text: string;
  sender: string;
  isOwn: boolean;
  timestamp: number;
  attachment: Attachment["kind"] | null;
  // Сколько сообщений после найденного: iOS грузит ленту с конца и по этому
  // числу понимает, сколько надо подгрузить, чтобы дойти до результата.
  fromEnd: number;
};

export async function searchChat(chatId: string, userId: string, query: string): Promise<SearchHit[] | null> {
  const q = query.trim().toLowerCase();
  const db = await loadDb();
  const chat = memberChat(db, chatId, userId);
  if (!chat) return null;
  if (q.length === 0) return [];
  const usernameById = new Map(db.users.map((u) => [u.id, u.username]));
  const messages = db.messages.filter((m) => m.chatId === chatId).sort((a, b) => a.timestamp - b.timestamp);
  const hits: SearchHit[] = [];
  for (let i = messages.length - 1; i >= 0 && hits.length < SEARCH_LIMIT; i--) {
    const m = messages[i];
    const haystack = [m.text, m.attachment?.name ?? "", m.transcript ?? ""].join("\n").toLowerCase();
    if (!haystack.includes(q)) continue;
    const text = m.text || m.transcript || attachmentLabel(m.attachment);
    // Кусок вокруг совпадения, чтобы найденное было видно в длинном тексте.
    const at = text.toLowerCase().indexOf(q);
    const start = at > 60 ? at - 40 : 0;
    hits.push({
      id: m.id,
      text: (start > 0 ? "…" : "") + snippet(text.slice(start)),
      sender: usernameById.get(m.senderId) ?? "Пользователь",
      isOwn: m.senderId === userId,
      timestamp: m.timestamp,
      attachment: m.attachment?.kind ?? null,
      fromEnd: messages.length - 1 - i,
    });
  }
  return hits;
}

/* ---------- Расшифровка голосовых ---------- */

// Расшифровку делает устройство (iOS, распознавание речи на iPhone) и
// сохраняет здесь — её видят все участники чата, и в вебе тоже.
export const setTranscript = transaction(async function setTranscript(
  chatId: string,
  messageId: string,
  userId: string,
  text: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const trimmed = text.trim().slice(0, MAX_TRANSCRIPT_LENGTH);
  if (!trimmed) return { ok: false, reason: "Пустая расшифровка" };
  const db = await loadDb();
  const chat = memberChat(db, chatId, userId);
  if (!chat) return { ok: false, reason: "Чат не найден" };
  const message = db.messages.find((m) => m.id === messageId && m.chatId === chatId);
  if (!message) return { ok: false, reason: "Сообщение не найдено" };
  if (message.attachment?.kind !== "audio") return { ok: false, reason: "Это не голосовое" };
  // Чужую готовую расшифровку перезаписывает только автор голосового.
  if (message.transcript && message.senderId !== userId) return { ok: true };
  message.transcript = trimmed;
  await saveDb(db);
  return { ok: true };
});

/* ---------- Закреплённые чаты и папки ---------- */

export type FolderView = ChatFolder;

export function prefsOf(db: Db, userId: string): UserPrefs {
  return (db.userPrefs ?? []).find((p) => p.userId === userId) ?? { userId, pinnedChats: [], folders: [] };
}

export function upsertPrefs(db: Db, prefs: UserPrefs): void {
  const list = db.userPrefs ?? (db.userPrefs = []);
  const index = list.findIndex((p) => p.userId === prefs.userId);
  if (index >= 0) list[index] = prefs;
  else list.push(prefs);
}

// Папки для клиента: только чаты, в которых пользователь ещё состоит.
export function foldersFor(db: Db, userId: string): FolderView[] {
  const mine = new Set(db.chats.filter((c) => c.members.includes(userId)).map((c) => c.id));
  return prefsOf(db, userId).folders.map((f) => ({ ...f, chatIds: f.chatIds.filter((id) => mine.has(id)) }));
}

export const setChatPinned = transaction(async function setChatPinned(
  chatId: string,
  userId: string,
  pinned: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const db = await loadDb();
  if (!memberChat(db, chatId, userId)) return { ok: false, reason: "Чат не найден" };
  const prefs = prefsOf(db, userId);
  const mine = new Set(db.chats.filter((c) => c.members.includes(userId)).map((c) => c.id));
  const list = prefs.pinnedChats.filter((id) => id !== chatId && mine.has(id));
  if (pinned) {
    if (list.length >= MAX_PINNED_CHATS) {
      return { ok: false, reason: `Закрепить можно не больше ${MAX_PINNED_CHATS} чатов` };
    }
    list.unshift(chatId);
  }
  upsertPrefs(db, { ...prefs, pinnedChats: list });
  await saveDb(db);
  return { ok: true };
});

const EMOJI_PATTERN = /^\p{Extended_Pictographic}(‍?\p{Extended_Pictographic}|️|\p{Emoji_Modifier})*$/u;

export const setFolders = transaction(async function setFolders(
  userId: string,
  raw: unknown,
): Promise<{ ok: true; folders: FolderView[] } | { ok: false; reason: string }> {
  if (!Array.isArray(raw)) return { ok: false, reason: "Некорректный список папок" };
  if (raw.length > MAX_FOLDERS) return { ok: false, reason: `Не больше ${MAX_FOLDERS} папок` };

  const db = await loadDb();
  const mine = new Set(db.chats.filter((c) => c.members.includes(userId)).map((c) => c.id));
  const folders: ChatFolder[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "object" || item === null) return { ok: false, reason: "Некорректная папка" };
    const { id, name, emoji, chatIds } = item as Record<string, unknown>;
    const title = typeof name === "string" ? name.trim() : "";
    if (!title) return { ok: false, reason: "У папки должно быть название" };
    if (title.length > MAX_FOLDER_NAME) {
      return { ok: false, reason: `Название папки — не длиннее ${MAX_FOLDER_NAME} символов` };
    }
    const folderId =
      typeof id === "string" && /^[a-zA-Z0-9_-]{1,40}$/.test(id) && !seen.has(id)
        ? id
        : randomBytes(6).toString("hex");
    seen.add(folderId);
    const icon = typeof emoji === "string" && EMOJI_PATTERN.test(emoji) && emoji.length <= 16 ? emoji : null;
    const ids = Array.isArray(chatIds)
      ? [...new Set(chatIds.filter((c): c is string => typeof c === "string" && mine.has(c)))]
      : [];
    folders.push({ id: folderId, name: title, emoji: icon, chatIds: ids.slice(0, MAX_FOLDER_CHATS) });
  }

  upsertPrefs(db, { ...prefsOf(db, userId), folders });
  await saveDb(db);
  return { ok: true, folders };
});

export async function getFolders(userId: string): Promise<FolderView[]> {
  return foldersFor(await loadDb(), userId);
}
