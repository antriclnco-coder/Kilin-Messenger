import { randomBytes } from "node:crypto";
import { announceMessage, type NewMessageAnnouncement } from "./announce";
import {
  stmt,
  write,
  type Attachment,
  type Chat,
  type ChatFolder,
  type ScheduledMessage,
  type UserPrefs,
} from "./db";
import { blockReason } from "./moderation";
import {
  chatById,
  companionOf,
  dropOrphanMedia,
  insertMessage,
  mapScheduled,
  memberChat,
  membersOf,
  messageIn,
  messagesByIds,
  usernameOf,
  usersByIds,
} from "./rows";
import { SUPPORT_USER_ID } from "./support";
import { scheduleAssistantReply } from "./assistant";
import { mentionedMemberIds } from "./group-extras";
import { hasRight } from "./channels";

/*
  Дополнительные возможности чатов: отложенные сообщения, закреплённые
  сообщения, поиск по чату, расшифровки голосовых, закреплённые чаты и папки.
  Контракт с приложением — docs/api.md.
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

export function attachmentLabel(attachment: Pick<Attachment, "kind" | "round"> | null | undefined): string {
  if (!attachment) return "";
  if (attachment.kind === "video") return attachment.round ? "Видеосообщение" : "Видео";
  if (attachment.kind === "audio") return "Голосовое сообщение";
  return "Фото";
}

function snippet(text: string, length = SNIPPET_LENGTH): string {
  return text.length > length ? text.slice(0, length) + "…" : text;
}

// Получатели нового сообщения: все участники, кроме автора. mentioned —
// упомянут в группе по @логину: ему push приходит, даже если чат без звука.
export function recipientsOf(chatId: string, senderId: string, text = ""): NewMessageAnnouncement["recipients"] {
  // Канал: подписчиков тысячи, логины и упоминания не нужны — только кому и с каким мьютом.
  if (chatById(chatId)?.kind === "channel") {
    return (
      stmt("SELECT user_id, muted FROM chat_members WHERE chat_id = ? AND user_id <> ?").all(chatId, senderId) as {
        user_id: string;
        muted: number;
      }[]
    ).map((m) => ({ id: m.user_id, username: null, muted: m.muted === 1 }));
  }
  const members = membersOf(chatId).filter((m) => m.userId !== senderId);
  const users = usersByIds(members.map((m) => m.userId));
  const mentioned = mentionedMemberIds(chatId, senderId, text);
  return members.map((m) => ({
    id: m.userId,
    username: users.get(m.userId)?.username ?? null,
    muted: m.muted,
    mentioned: mentioned.has(m.userId),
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

export function scheduledOf(chatId: string, senderId: string): ScheduledMessage[] {
  return (
    stmt("SELECT * FROM scheduled WHERE chat_id = ? AND sender_id = ? ORDER BY send_at").all(chatId, senderId) as Parameters<
      typeof mapScheduled
    >[0][]
  ).map(mapScheduled);
}

function scheduledById(id: string): ScheduledMessage | null {
  const row = stmt("SELECT * FROM scheduled WHERE id = ?").get(id) as Parameters<typeof mapScheduled>[0] | undefined;
  return row ? mapScheduled(row) : null;
}

// Внутри write(): отложенное сообщение ждёт своего часа в таблице scheduled.
export function scheduleMessage(
  chat: Chat,
  senderId: string,
  fields: { text: string; replyTo?: string; attachment: Attachment | null; sendAt: number; clientId?: string },
): { ok: true; scheduled: ScheduledMessage } | { ok: false; reason: string } {
  if (fields.clientId) {
    const row = stmt("SELECT id FROM scheduled WHERE sender_id = ? AND client_id = ?").get(senderId, fields.clientId) as
      | { id: string }
      | undefined;
    const existing = row ? scheduledById(row.id) : null;
    if (existing) return { ok: true, scheduled: existing };
  }
  if (fields.sendAt - Date.now() > MAX_SCHEDULE_AHEAD_MS) {
    return { ok: false, reason: "Отложить можно не больше чем на год" };
  }
  const mine = (stmt("SELECT COUNT(*) AS n FROM scheduled WHERE chat_id = ? AND sender_id = ?").get(chat.id, senderId) as {
    n: number;
  }).n;
  if (mine >= MAX_SCHEDULED_PER_CHAT) {
    return { ok: false, reason: `В чате уже ${MAX_SCHEDULED_PER_CHAT} отложенных сообщений` };
  }
  const record: ScheduledMessage = {
    id: randomBytes(10).toString("hex"),
    chatId: chat.id,
    senderId,
    text: fields.text,
    replyTo: fields.replyTo ?? null,
    attachment: fields.attachment,
    sendAt: fields.sendAt,
    createdAt: Date.now(),
    clientId: fields.clientId ?? null,
  };
  const a = record.attachment;
  stmt(`
    INSERT INTO scheduled (id, chat_id, sender_id, text, reply_to, media_id, att_kind, att_name, att_width, att_height,
      att_round, send_at, created_at, client_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    record.id,
    record.chatId,
    senderId,
    record.text,
    record.replyTo,
    a?.mediaId ?? null,
    a?.kind ?? null,
    a?.name ?? null,
    a?.width ?? null,
    a?.height ?? null,
    a?.round ? 1 : 0,
    record.sendAt,
    record.createdAt,
    record.clientId,
  );
  return { ok: true, scheduled: record };
}

// Внутри write(): переносит наступившие отложенные сообщения в чаты.
// Возвращает, о чём надо уведомить получателей, — после записи.
export function takeDueScheduled(now = Date.now()): NewMessageAnnouncement[] {
  const due = (
    stmt("SELECT * FROM scheduled WHERE send_at <= ? ORDER BY send_at").all(now) as Parameters<typeof mapScheduled>[0][]
  ).map(mapScheduled);
  if (due.length === 0) return [];

  const announcements: NewMessageAnnouncement[] = [];
  const orphans: string[] = [];
  for (const item of due) {
    stmt("DELETE FROM scheduled WHERE id = ?").run(item.id);
    const chat = memberChat(item.chatId, item.senderId);
    // Автор успел выйти из группы или его заблокировали — сообщение не уходит.
    let blocked = false;
    if (chat?.kind === "dm") {
      const other = companionOf(chat.id, item.senderId);
      blocked = Boolean(other && blockReason(item.senderId, other));
    }
    // Автора могли разжаловать: в канал отложенное тоже пишут только с правом публикации.
    if (chat?.kind === "channel" && !hasRight(chat, item.senderId, "post")) blocked = true;
    if (!chat || blocked) {
      if (item.attachment) orphans.push(item.attachment.mediaId);
      continue;
    }
    const replyTo = item.replyTo && messageIn(chat.id, item.replyTo) ? item.replyTo : null;
    const message = insertMessage({
      chatId: chat.id,
      senderId: item.senderId,
      text: item.text,
      timestamp: now,
      replyTo,
      attachment: item.attachment,
      clientId: item.clientId,
    });
    announcements.push({
      chatId: chat.id,
      messageId: message.id,
      senderId: item.senderId,
      senderUsername: usernameOf(item.senderId),
      text: item.text,
      attachment: item.attachment ? { kind: item.attachment.kind, name: item.attachment.name, round: item.attachment.round } : null,
      groupTitle: chat.kind === "group" ? (chat.title ?? "Группа") : null,
      channelTitle: chat.kind === "channel" ? (chat.title ?? "Канал") : null,
      assistantChat:
        chat.kind === "dm" && item.senderId !== SUPPORT_USER_ID && companionOf(chat.id, item.senderId) === SUPPORT_USER_ID,
      recipients: recipientsOf(chat.id, item.senderId, item.text),
    });
  }
  dropOrphanMedia(orphans);
  return announcements;
}

export function announceAll(list: NewMessageAnnouncement[]): void {
  for (const item of list) {
    // Отложенное сообщение для Kilin — тоже вопрос, на который пора ответить.
    if (item.assistantChat) scheduleAssistantReply(item.chatId, item.senderId);
    void announceMessage(item);
  }
}

function hasDue(now: number): boolean {
  return stmt("SELECT 1 FROM scheduled WHERE send_at <= ? LIMIT 1").get(now) !== undefined;
}

// Доставка наступивших: фоновый таймер (instrumentation.ts) и обращения к
// списку чатов и ленте. База пишется, только если что-то наступило.
export function deliverDue(): NewMessageAnnouncement[] {
  const now = Date.now();
  if (!hasDue(now)) return [];
  return write(() => takeDueScheduled(now));
}

export async function deliverDueScheduled(): Promise<number> {
  const delivered = deliverDue();
  announceAll(delivered);
  return delivered.length;
}

export async function cancelScheduled(
  chatId: string,
  scheduledId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  return write(() => {
    const item = scheduledById(scheduledId);
    if (!item || item.chatId !== chatId || item.senderId !== userId) {
      return { ok: false as const, reason: "Отложенное сообщение не найдено" };
    }
    stmt("DELETE FROM scheduled WHERE id = ?").run(scheduledId);
    if (item.attachment) dropOrphanMedia([item.attachment.mediaId]);
    return { ok: true as const };
  });
}

// «Отправить сейчас»: срок переносится на текущий момент и доставка идёт как обычно.
export async function sendScheduledNow(
  chatId: string,
  scheduledId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const result = write(() => {
    const item = scheduledById(scheduledId);
    if (!item || item.chatId !== chatId || item.senderId !== userId) return null;
    const now = Date.now();
    stmt("UPDATE scheduled SET send_at = ? WHERE id = ?").run(now, scheduledId);
    return takeDueScheduled(now);
  });
  if (!result) return { ok: false, reason: "Отложенное сообщение не найдено" };
  announceAll(result);
  return { ok: true };
}

export async function rescheduleMessage(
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
  const changed = write(
    () =>
      stmt("UPDATE scheduled SET send_at = ? WHERE id = ? AND chat_id = ? AND sender_id = ?").run(
        Math.round(sendAt),
        scheduledId,
        chatId,
        userId,
      ).changes,
  );
  return changed > 0 ? { ok: true } : { ok: false, reason: "Отложенное сообщение не найдено" };
}

/* ---------- Закреплённые сообщения ---------- */

export type PinnedView = {
  id: string;
  text: string;
  sender: string;
  attachment: Attachment["kind"] | null;
  timestamp: number;
};

export function pinnedViews(chat: Chat, senderName: (id: string) => string): PinnedView[] {
  const messages = messagesByIds(chat.pinnedMessageIds);
  return [...chat.pinnedMessageIds]
    .reverse() // последнее закреплённое — первым
    .map((id) => messages.get(id))
    .filter((m) => m !== undefined && m.chatId === chat.id)
    .map((m) => ({
      id: m!.id,
      text: snippet(m!.text || attachmentLabel(m!.attachment), 200),
      sender: senderName(m!.senderId),
      attachment: m!.attachment?.kind ?? null,
      timestamp: m!.timestamp,
    }));
}

// Закрепить может любой участник личного чата; в группе — только админ.
export async function setMessagePinned(
  chatId: string,
  messageId: string,
  userId: string,
  pinned: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  return write(() => {
    const chat = memberChat(chatId, userId);
    if (!chat) return { ok: false as const, reason: "Чат не найден" };
    if (chat.kind === "group") {
      const admin = stmt("SELECT admin FROM chat_members WHERE chat_id = ? AND user_id = ?").get(chatId, userId) as {
        admin: number;
      };
      if (admin.admin !== 1) return { ok: false as const, reason: "Закреплять в группе может только админ" };
    }
    if (chat.kind === "channel" && !hasRight(chat, userId, "edit")) {
      return { ok: false as const, reason: "Закреплять в канале может только админ" };
    }
    if (!messageIn(chatId, messageId)) return { ok: false as const, reason: "Сообщение не найдено" };
    const list = chat.pinnedMessageIds.filter((id) => id !== messageId);
    if (pinned) {
      list.push(messageId);
      // Самые старые закрепы уходят, если набралось слишком много.
      while (list.length > MAX_PINNED_MESSAGES) list.shift();
    }
    stmt("UPDATE chats SET pinned_message_ids = ? WHERE id = ?").run(JSON.stringify(list), chatId);
    return { ok: true as const };
  });
}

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

type SearchRow = {
  id: string;
  sender_id: string;
  text: string;
  timestamp: number;
  att_kind: string | null;
  att_name: string | null;
  att_round: number;
  transcript: string | null;
};

// Поиск без учёта регистра и для кириллицы (lower() в SQLite — только ASCII),
// поэтому сравнение — в JS, по одному столбцу текста, без файлов.
export async function searchChat(chatId: string, userId: string, query: string): Promise<SearchHit[] | null> {
  const q = query.trim().toLowerCase();
  if (!memberChat(chatId, userId)) return null;
  if (q.length === 0) return [];
  const found: { row: SearchRow; fromEnd: number }[] = [];
  let fromEnd = 0;
  for (const row of stmt(`
    SELECT id, sender_id, text, timestamp, att_kind, att_name, att_round, transcript
    FROM messages WHERE chat_id = ? ORDER BY seq DESC`).iterate(chatId) as IterableIterator<SearchRow>) {
    const haystack = [row.text, row.att_name ?? "", row.transcript ?? ""].join("\n").toLowerCase();
    if (haystack.includes(q)) {
      found.push({ row, fromEnd });
      if (found.length >= SEARCH_LIMIT) break;
    }
    fromEnd++;
  }
  const users = usersByIds(found.map((f) => f.row.sender_id));
  return found.map(({ row, fromEnd: after }) => {
    const attachment = row.att_kind ? { kind: row.att_kind as Attachment["kind"], round: row.att_round === 1 } : null;
    const text = row.text || row.transcript || attachmentLabel(attachment);
    // Кусок вокруг совпадения, чтобы найденное было видно в длинном тексте.
    const at = text.toLowerCase().indexOf(q);
    const start = at > 60 ? at - 40 : 0;
    return {
      id: row.id,
      text: (start > 0 ? "…" : "") + snippet(text.slice(start)),
      sender: users.get(row.sender_id)?.username ?? "Пользователь",
      isOwn: row.sender_id === userId,
      timestamp: row.timestamp,
      attachment: attachment?.kind ?? null,
      fromEnd: after,
    };
  });
}

/* ---------- Расшифровка голосовых ---------- */

// Расшифровку делает устройство (распознавание речи на iPhone) и сохраняет
// здесь — её видят все участники чата.
export async function setTranscript(
  chatId: string,
  messageId: string,
  userId: string,
  text: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const trimmed = text.trim().slice(0, MAX_TRANSCRIPT_LENGTH);
  if (!trimmed) return { ok: false, reason: "Пустая расшифровка" };
  return write(() => {
    if (!memberChat(chatId, userId)) return { ok: false as const, reason: "Чат не найден" };
    const message = messageIn(chatId, messageId);
    if (!message) return { ok: false as const, reason: "Сообщение не найдено" };
    if (message.attachment?.kind !== "audio") return { ok: false as const, reason: "Это не голосовое" };
    // Чужую готовую расшифровку перезаписывает только автор голосового.
    if (message.transcript && message.senderId !== userId) return { ok: true as const };
    stmt("UPDATE messages SET transcript = ? WHERE id = ?").run(trimmed, messageId);
    return { ok: true as const };
  });
}

/* ---------- Закреплённые чаты и папки ---------- */

export type FolderView = ChatFolder;

type PrefsRow = { user_id: string; pinned_chats: string; folders: string; assistant_model: string | null };

function parseJson<T>(raw: string, fallback: T): T {
  try {
    const value = JSON.parse(raw) as T;
    return Array.isArray(fallback) && !Array.isArray(value) ? fallback : value;
  } catch {
    return fallback;
  }
}

export function prefsOf(userId: string): UserPrefs {
  const row = stmt("SELECT * FROM user_prefs WHERE user_id = ?").get(userId) as PrefsRow | undefined;
  if (!row) return { userId, pinnedChats: [], folders: [] };
  return {
    userId,
    pinnedChats: parseJson<string[]>(row.pinned_chats, []),
    folders: parseJson<ChatFolder[]>(row.folders, []),
    ...(row.assistant_model ? { assistantModel: row.assistant_model } : {}),
  };
}

export function upsertPrefs(prefs: UserPrefs): void {
  stmt(`
    INSERT INTO user_prefs (user_id, pinned_chats, folders, assistant_model) VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET pinned_chats = excluded.pinned_chats, folders = excluded.folders,
      assistant_model = excluded.assistant_model`).run(
    prefs.userId,
    JSON.stringify(prefs.pinnedChats),
    JSON.stringify(prefs.folders),
    prefs.assistantModel ?? null,
  );
}

function myChatIds(userId: string): Set<string> {
  return new Set((stmt("SELECT chat_id FROM chat_members WHERE user_id = ?").all(userId) as { chat_id: string }[]).map((r) => r.chat_id));
}

// Папки для клиента: только чаты, в которых пользователь ещё состоит.
export function foldersFor(userId: string, mine = myChatIds(userId)): FolderView[] {
  return prefsOf(userId).folders.map((f) => ({ ...f, chatIds: f.chatIds.filter((id) => mine.has(id)) }));
}

export async function setChatPinned(
  chatId: string,
  userId: string,
  pinned: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  return write(() => {
    if (!memberChat(chatId, userId)) return { ok: false as const, reason: "Чат не найден" };
    const prefs = prefsOf(userId);
    const mine = myChatIds(userId);
    const list = prefs.pinnedChats.filter((id) => id !== chatId && mine.has(id));
    if (pinned) {
      if (list.length >= MAX_PINNED_CHATS) {
        return { ok: false as const, reason: `Закрепить можно не больше ${MAX_PINNED_CHATS} чатов` };
      }
      list.unshift(chatId);
    }
    upsertPrefs({ ...prefs, pinnedChats: list });
    return { ok: true as const };
  });
}

const EMOJI_PATTERN = /^\p{Extended_Pictographic}(‍?\p{Extended_Pictographic}|️|\p{Emoji_Modifier})*$/u;

export async function setFolders(
  userId: string,
  raw: unknown,
): Promise<{ ok: true; folders: FolderView[] } | { ok: false; reason: string }> {
  if (!Array.isArray(raw)) return { ok: false, reason: "Некорректный список папок" };
  if (raw.length > MAX_FOLDERS) return { ok: false, reason: `Не больше ${MAX_FOLDERS} папок` };

  const mine = myChatIds(userId);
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

  write(() => upsertPrefs({ ...prefsOf(userId), folders }));
  return { ok: true, folders };
}

export async function getFolders(userId: string): Promise<FolderView[]> {
  return foldersFor(userId);
}

