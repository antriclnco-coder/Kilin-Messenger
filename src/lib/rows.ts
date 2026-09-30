import { randomBytes } from "node:crypto";
import {
  idList,
  lastSeenOf,
  stmt,
  type Attachment,
  type Chat,
  type ChatKind,
  type Member,
  type Message,
  type MessageButton,
  type ScheduledMessage,
  type Session,
  type User,
} from "./db";
import { enqueueMemberChange, enqueueMessageForBots } from "./bot-updates";

/*
  Общие запросы к SQLite: строки таблиц → типы из db.ts. Модули (чаты,
  вход, контакты, Kilin) собирают из них свою логику. Всё синхронное —
  вызывать внутри read()/write() или по одному.
*/

/* ----- Пользователи ----- */

type UserRow = {
  id: string;
  email: string;
  password_hash: string;
  salt: string;
  username: string | null;
  first_name: string;
  last_name: string;
  phone: string | null;
  created_at: number;
  last_seen_at: number;
  bio: string;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  is_bot: number;
};

export function mapUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    salt: row.salt,
    username: row.username,
    firstName: row.first_name,
    lastName: row.last_name,
    phone: row.phone,
    createdAt: row.created_at,
    lastSeenAt: lastSeenOf(row.id, row.last_seen_at),
    bio: row.bio,
    avatar: row.avatar,
    emoji: row.emoji,
    color: row.color,
    gradient: row.gradient,
    isBot: row.is_bot === 1,
  };
}

export function userById(id: string): User | null {
  const row = stmt("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
  return row ? mapUser(row) : null;
}

export function userByUsername(username: string): User | null {
  const row = stmt("SELECT * FROM users WHERE username = ?").get(username) as UserRow | undefined;
  return row ? mapUser(row) : null;
}

export function userByEmail(email: string): User | null {
  const row = stmt("SELECT * FROM users WHERE email = ?").get(email) as UserRow | undefined;
  return row ? mapUser(row) : null;
}

export function userByPhone(phone: string): User | null {
  const row = stmt("SELECT * FROM users WHERE phone = ? LIMIT 1").get(phone) as UserRow | undefined;
  return row ? mapUser(row) : null;
}

export function usersByIds(ids: Iterable<string>): Map<string, User> {
  const rows = stmt("SELECT * FROM users WHERE id IN (SELECT value FROM json_each(?))").all(idList(ids)) as UserRow[];
  return new Map(rows.map((row) => [row.id, mapUser(row)]));
}

// Логин и нормализованные «@логин», «Логин» — к виду из базы.
export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase().replace(/^@/, "");
}

export function usernameOf(id: string): string | null {
  const row = stmt("SELECT username FROM users WHERE id = ?").get(id) as { username: string | null } | undefined;
  return row?.username ?? null;
}

/* ----- Сеансы ----- */

type SessionRow = {
  token: string;
  user_id: string;
  created_at: number;
  device: string | null;
  system: string | null;
  app: string | null;
  ip: string | null;
};

export function mapSession(row: SessionRow): Session {
  return {
    token: row.token,
    userId: row.user_id,
    createdAt: row.created_at,
    ...(row.device ? { device: row.device } : {}),
    ...(row.system ? { system: row.system } : {}),
    ...(row.app ? { app: row.app } : {}),
    ...(row.ip ? { ip: row.ip } : {}),
  };
}

/* ----- Чаты и участники ----- */

type ChatRow = {
  id: string;
  kind: string;
  title: string | null;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  created_by: string | null;
  created_at: number;
  pinned_message_ids: string;
};

function parseIds(raw: string | null | undefined): string[] {
  try {
    const value = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

export function mapChat(row: ChatRow): Chat {
  return {
    id: row.id,
    kind: (["dm", "group", "channel", "saved", "system"].includes(row.kind) ? row.kind : "dm") as ChatKind,
    title: row.title,
    avatar: row.avatar,
    emoji: row.emoji,
    color: row.color,
    gradient: row.gradient,
    createdBy: row.created_by,
    createdAt: row.created_at,
    pinnedMessageIds: parseIds(row.pinned_message_ids),
  };
}

export function chatById(id: string): Chat | null {
  const row = stmt("SELECT * FROM chats WHERE id = ?").get(id) as ChatRow | undefined;
  return row ? mapChat(row) : null;
}

export function insertChat(chat: Omit<Chat, "pinnedMessageIds"> & { pinnedMessageIds?: string[] }): void {
  stmt(`
    INSERT INTO chats (id, kind, title, avatar, emoji, color, gradient, created_by, created_at, pinned_message_ids)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    chat.id,
    chat.kind,
    chat.title,
    chat.avatar,
    chat.emoji,
    chat.color,
    chat.gradient,
    chat.createdBy,
    chat.createdAt,
    JSON.stringify(chat.pinnedMessageIds ?? []),
  );
}

export function setPinnedMessageIds(chatId: string, ids: string[]): void {
  stmt("UPDATE chats SET pinned_message_ids = ? WHERE id = ?").run(JSON.stringify(ids), chatId);
}

type MemberRow = {
  chat_id: string;
  user_id: string;
  admin: number;
  muted: number;
  started: number;
  read_seq: number;
  rights: number;
};

function mapMember(row: MemberRow): Member {
  return {
    chatId: row.chat_id,
    userId: row.user_id,
    admin: row.admin === 1,
    muted: row.muted === 1,
    started: row.started === 1,
    readSeq: row.read_seq,
    rights: row.rights ?? 0,
  };
}

export function memberOf(chatId: string, userId: string): Member | null {
  const row = stmt("SELECT * FROM chat_members WHERE chat_id = ? AND user_id = ?").get(chatId, userId) as
    | MemberRow
    | undefined;
  return row ? mapMember(row) : null;
}

// Участники в порядке вступления.
export function membersOf(chatId: string): Member[] {
  return (stmt("SELECT * FROM chat_members WHERE chat_id = ? ORDER BY rowid").all(chatId) as MemberRow[]).map(mapMember);
}

export function memberIdsOf(chatId: string): string[] {
  return (stmt("SELECT user_id FROM chat_members WHERE chat_id = ? ORDER BY rowid").all(chatId) as { user_id: string }[]).map(
    (r) => r.user_id,
  );
}

export function isMember(chatId: string, userId: string): boolean {
  return stmt("SELECT 1 FROM chat_members WHERE chat_id = ? AND user_id = ?").get(chatId, userId) !== undefined;
}

// Чат, в котором пользователь состоит, или null.
export function memberChat(chatId: string, userId: string): Chat | null {
  const row = stmt(
    `SELECT c.* FROM chats c JOIN chat_members m ON m.chat_id = c.id
     WHERE c.id = ? AND m.user_id = ?
       AND NOT EXISTS (SELECT 1 FROM channels ch WHERE ch.chat_id = c.id AND ch.banned = 1)`,
  ).get(chatId, userId) as ChatRow | undefined;
  return row ? mapChat(row) : null;
}

export function addMember(
  chatId: string,
  userId: string,
  flags: { admin?: boolean; muted?: boolean; started?: boolean; rights?: number; readSeq?: number } = {},
): void {
  const result = stmt(
    "INSERT OR IGNORE INTO chat_members (chat_id, user_id, admin, muted, started, rights, read_seq) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    chatId,
    userId,
    flags.admin ? 1 : 0,
    flags.muted ? 1 : 0,
    flags.started ? 1 : 0,
    flags.rights ?? 0,
    flags.readSeq ?? 0,
  );
  // Бота добавили в группу — он узнаёт об этом событием my_chat_member.
  if (result.changes > 0) enqueueMemberChange(chatId, userId, "member");
}

export function removeMember(chatId: string, userId: string): void {
  const result = stmt("DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?").run(chatId, userId);
  if (result.changes > 0) enqueueMemberChange(chatId, userId, "left");
}

export function companionOf(chatId: string, userId: string): string | null {
  const row = stmt("SELECT user_id FROM chat_members WHERE chat_id = ? AND user_id <> ? ORDER BY rowid LIMIT 1").get(
    chatId,
    userId,
  ) as { user_id: string } | undefined;
  return row?.user_id ?? null;
}

// Удалить чат целиком: участники, сообщения, реакции и отложенные уходят
// каскадом, файлы — если на них больше никто не ссылается.
export function deleteChat(chatId: string): void {
  const media = (
    stmt(
      "SELECT media_id FROM messages WHERE chat_id = ? AND media_id IS NOT NULL UNION SELECT media_id FROM scheduled WHERE chat_id = ? AND media_id IS NOT NULL",
    ).all(chatId, chatId) as { media_id: string }[]
  ).map((r) => r.media_id);
  stmt("DELETE FROM chats WHERE id = ?").run(chatId);
  dropOrphanMedia(media);
}

/* ----- Сообщения ----- */

export type MessageRow = {
  seq: number;
  id: string;
  chat_id: string;
  sender_id: string;
  text: string;
  timestamp: number;
  reply_to: string | null;
  media_id: string | null;
  att_kind: string | null;
  att_name: string | null;
  att_width: number | null;
  att_height: number | null;
  att_round: number;
  edited: number;
  forwarded_from: string | null;
  client_id: string | null;
  transcript: string | null;
  album_id: string | null;
  views: number;
  buttons: string | null;
};

type AttachmentColumns = Pick<
  MessageRow,
  "media_id" | "att_kind" | "att_name" | "att_width" | "att_height" | "att_round"
>;

function mapAttachment(row: AttachmentColumns): Attachment | null {
  if (!row.media_id || !row.att_kind) return null;
  return {
    kind: row.att_kind as Attachment["kind"],
    name: row.att_name ?? "файл",
    mediaId: row.media_id,
    ...(row.att_width && row.att_height ? { width: row.att_width, height: row.att_height } : {}),
    ...(row.att_round ? { round: true } : {}),
  };
}

export function mapMessage(row: MessageRow): Message {
  return {
    seq: row.seq,
    id: row.id,
    chatId: row.chat_id,
    senderId: row.sender_id,
    text: row.text,
    timestamp: row.timestamp,
    replyTo: row.reply_to,
    attachment: mapAttachment(row),
    edited: row.edited === 1,
    forwardedFrom: row.forwarded_from,
    clientId: row.client_id,
    transcript: row.transcript,
    albumId: row.album_id,
    views: row.views ?? 0,
    buttons: parseButtons(row.buttons),
  };
}

// Кнопки хранятся JSON-ом; битая запись — как будто кнопок нет.
export function parseButtons(raw: string | null | undefined): Message["buttons"] {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) && value.length > 0 ? (value as MessageButton[][]) : null;
  } catch {
    return null;
  }
}

export function messageIn(chatId: string, messageId: string): Message | null {
  const row = stmt("SELECT * FROM messages WHERE id = ? AND chat_id = ?").get(messageId, chatId) as MessageRow | undefined;
  return row ? mapMessage(row) : null;
}

export function messagesByIds(ids: Iterable<string>): Map<string, Message> {
  const rows = stmt("SELECT * FROM messages WHERE id IN (SELECT value FROM json_each(?))").all(idList(ids)) as MessageRow[];
  return new Map(rows.map((row) => [row.id, mapMessage(row)]));
}

export function lastMessageOf(chatId: string): Message | null {
  const row = stmt("SELECT * FROM messages WHERE chat_id = ? ORDER BY seq DESC LIMIT 1").get(chatId) as
    | MessageRow
    | undefined;
  return row ? mapMessage(row) : null;
}

export function maxSeqOf(chatId: string): number {
  const row = stmt("SELECT MAX(seq) AS seq FROM messages WHERE chat_id = ?").get(chatId) as { seq: number | null };
  return row.seq ?? 0;
}

export type NewMessage = {
  chatId: string;
  senderId: string;
  text: string;
  timestamp?: number;
  replyTo?: string | null;
  attachment?: Attachment | null;
  forwardedFrom?: string | null;
  clientId?: string | null;
  albumId?: string | null;
  buttons?: MessageButton[][] | null;
};

export function insertMessage(fields: NewMessage): Message {
  const id = randomBytes(10).toString("hex");
  const attachment = fields.attachment ?? null;
  const timestamp = fields.timestamp ?? Date.now();
  const result = stmt(`
    INSERT INTO messages (id, chat_id, sender_id, text, timestamp, reply_to, media_id, att_kind, att_name,
      att_width, att_height, att_round, forwarded_from, client_id, album_id, buttons)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id,
    fields.chatId,
    fields.senderId,
    fields.text,
    timestamp,
    fields.replyTo ?? null,
    attachment?.mediaId ?? null,
    attachment?.kind ?? null,
    attachment?.name ?? null,
    attachment?.width ?? null,
    attachment?.height ?? null,
    attachment?.round ? 1 : 0,
    fields.forwardedFrom ?? null,
    fields.clientId ?? null,
    fields.albumId ?? null,
    fields.buttons && fields.buttons.length > 0 ? JSON.stringify(fields.buttons) : null,
  );
  const message: Message = {
    seq: Number(result.lastInsertRowid),
    id,
    chatId: fields.chatId,
    senderId: fields.senderId,
    text: fields.text,
    timestamp,
    replyTo: fields.replyTo ?? null,
    attachment,
    edited: false,
    forwardedFrom: fields.forwardedFrom ?? null,
    clientId: fields.clientId ?? null,
    transcript: null,
    albumId: fields.albumId ?? null,
    views: 0,
    buttons: fields.buttons && fields.buttons.length > 0 ? fields.buttons : null,
  };
  // Боты, которые состоят в чате, получают сообщение как событие (bot-updates.ts).
  enqueueMessageForBots(message);
  return message;
}

// Удаление сообщений: ответы на них теряют цитату, закрепы снимаются,
// реакции уходят каскадом, файлы — если больше не нужны.
export function deleteMessages(chatId: string, ids: string[]): void {
  if (ids.length === 0) return;
  const list = idList(ids);
  const media = (
    stmt(
      "SELECT media_id FROM messages WHERE id IN (SELECT value FROM json_each(?)) AND media_id IS NOT NULL",
    ).all(list) as { media_id: string }[]
  ).map((r) => r.media_id);
  stmt("UPDATE messages SET reply_to = NULL WHERE reply_to IN (SELECT value FROM json_each(?))").run(list);
  stmt("DELETE FROM messages WHERE id IN (SELECT value FROM json_each(?))").run(list);
  const chat = chatById(chatId);
  if (chat) {
    const removed = new Set(ids);
    const pinned = chat.pinnedMessageIds.filter((id) => !removed.has(id));
    if (pinned.length !== chat.pinnedMessageIds.length) setPinnedMessageIds(chatId, pinned);
  }
  dropOrphanMedia(media);
}

/* ----- Прочитанность ----- */

// Отметить всё в чате прочитанным пользователем. true — отметка сдвинулась.
export function markChatRead(chatId: string, userId: string): boolean {
  const top = maxSeqOf(chatId);
  const result = stmt("UPDATE chat_members SET read_seq = ? WHERE chat_id = ? AND user_id = ? AND read_seq < ?").run(
    top,
    chatId,
    userId,
    top,
  );
  return result.changes > 0;
}

export function unreadCount(chatId: string, userId: string, readSeq: number): number {
  const row = stmt("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND seq > ? AND sender_id <> ?").get(
    chatId,
    readSeq,
    userId,
  ) as { n: number };
  return row.n;
}

// Докуда прочитали остальные участники (для галочек своих сообщений).
export function othersReadSeq(chatId: string, userId: string): number {
  const row = stmt("SELECT MAX(read_seq) AS seq FROM chat_members WHERE chat_id = ? AND user_id <> ?").get(chatId, userId) as {
    seq: number | null;
  };
  return row.seq ?? 0;
}

/* ----- Файлы ----- */

// data-URL → байты в таблице media. Возвращает id файла.
export function saveMedia(dataUrl: string): string | null {
  const match = /^data:([^;,]+)(;base64)?,([\s\S]*)$/.exec(dataUrl);
  if (!match) return null;
  const [, mime, base64, payload] = match;
  const data = base64 ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload));
  const id = randomBytes(12).toString("hex");
  stmt("INSERT INTO media (id, mime, data) VALUES (?, ?, ?)").run(id, mime.toLowerCase(), data);
  return id;
}

export function mediaById(id: string): { mime: string; data: Buffer } | null {
  return (stmt("SELECT mime, data FROM media WHERE id = ?").get(id) as { mime: string; data: Buffer } | undefined) ?? null;
}

// Файлы, на которые больше не ссылается ни одно сообщение и ни одно отложенное.
export function dropOrphanMedia(ids: Iterable<string>): void {
  const list = idList(ids);
  if (list === "[]") return;
  stmt(`
    DELETE FROM media WHERE id IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM messages WHERE media_id = media.id)
      AND NOT EXISTS (SELECT 1 FROM scheduled WHERE media_id = media.id)`).run(list);
}

/* ----- Отложенные ----- */

type ScheduledRow = AttachmentColumns & {
  id: string;
  chat_id: string;
  sender_id: string;
  text: string;
  reply_to: string | null;
  send_at: number;
  created_at: number;
  client_id: string | null;
};

export function mapScheduled(row: ScheduledRow): ScheduledMessage {
  return {
    id: row.id,
    chatId: row.chat_id,
    senderId: row.sender_id,
    text: row.text,
    replyTo: row.reply_to,
    attachment: mapAttachment(row),
    sendAt: row.send_at,
    createdAt: row.created_at,
    clientId: row.client_id,
  };
}
