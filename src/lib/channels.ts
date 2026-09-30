import { randomBytes } from "node:crypto";
import { idList, read, stmt, write, type Chat, type Member } from "./db";
import {
  AVATAR_COLORS,
  isAvatarColor,
  isAvatarDataUrl,
  isAvatarEmoji,
  isAvatarGradientIndex,
} from "./palette";
import { fullName } from "./phone";
import {
  addMember,
  chatById,
  deleteChat,
  insertChat,
  maxSeqOf,
  memberOf,
  normalizeUsername,
  userByUsername,
  usersByIds,
} from "./rows";
import { SUPPORT_USERNAME } from "./support";

/*
  Каналы: чат вида `channel`, где пишут только владелец и админы, а
  остальные — подписчики: читают, ставят реакции и смотрят посты.

  Роли: владелец — chats.created_by, админ — chat_members.admin с правами
  rights (битовая маска CHANNEL_RIGHT), подписчик — просто участник.
  Публичный канал имеет @имя (channels.username): его находят поиском и
  открывают по ссылке /c/<имя>; частный — только по ссылке-приглашению
  (group_links, как у групп). Список подписчиков видят только админы,
  остальным отдаётся только число. Контракт — docs/api.md.
*/

export const CHANNEL_RIGHT = { post: 1, edit: 2, delete: 4, invite: 8, manage: 16 } as const;
export type ChannelRightName = keyof typeof CHANNEL_RIGHT;
export const ALL_RIGHTS = 31;
// Права нового админа по умолчанию: всё, кроме управления каналом.
export const DEFAULT_ADMIN_RIGHTS = CHANNEL_RIGHT.post | CHANNEL_RIGHT.edit | CHANNEL_RIGHT.delete | CHANNEL_RIGHT.invite;

export const MAX_CHANNEL_TITLE = 60;
export const MAX_CHANNEL_DESCRIPTION = 255;
export const MAX_CHANNEL_POST_LENGTH = 10000;
export const MAX_OWNED_CHANNELS = 10;
export const MAX_CHANNEL_SUBSCRIBERS = Number(process.env.KILIN_CHANNEL_MAX_SUBSCRIBERS) > 0
  ? Math.floor(Number(process.env.KILIN_CHANNEL_MAX_SUBSCRIBERS))
  : 50_000;
// Не чаще стольких постов от одного автора в минуту: канал не для флуда.
const MAX_POSTS_PER_MINUTE = 20;
const MAX_VIEW_IDS = 100;
const SEARCH_LIMIT = 20;
const MEMBERS_PAGE = 50;

const CHANNEL_USERNAME = /^[a-z][a-z0-9_]{4,31}$/;
// Имена, которые нельзя занять: их принимают за служебные или за самого Kilin.
const RESERVED_USERNAMES = new Set([
  SUPPORT_USERNAME,
  "kilin",
  "kilin_official",
  "botfather",
  "system",
  "admin",
  "administrator",
  "support",
  "help",
  "moderator",
  "official",
  "news",
  "telegram",
]);

export type ChannelRole = "owner" | "admin" | "subscriber";
export type ChannelRightsView = Record<ChannelRightName, boolean>;

export type ChannelMeta = {
  username: string | null;
  description: string;
  signatures: boolean;
  protectedContent: boolean;
  banned: boolean;
};

type ChannelRow = {
  chat_id: string;
  username: string | null;
  description: string;
  signatures: number;
  protected: number;
  banned: number;
};

// Строка для поиска по названию и описанию: регистр приводит JS (у SQLite
// lower() кириллицу не знает).
function searchKey(title: string, description: string): string {
  return `${title}\n${description}`.toLowerCase();
}

function mapMeta(row: ChannelRow): ChannelMeta {
  return {
    username: row.username,
    description: row.description,
    signatures: row.signatures === 1,
    protectedContent: row.protected === 1,
    banned: row.banned === 1,
  };
}

export function channelMeta(chatId: string): ChannelMeta | null {
  const row = stmt("SELECT * FROM channels WHERE chat_id = ?").get(chatId) as ChannelRow | undefined;
  return row ? mapMeta(row) : null;
}

// Занято ли имя каналом: общий словарь имён — человек не займёт имя канала и наоборот.
export function channelUsernameTaken(username: string): boolean {
  return stmt("SELECT 1 FROM channels WHERE username = ?").get(username) !== undefined;
}

export function isChannel(chatId: string): boolean {
  return stmt("SELECT 1 FROM chats WHERE id = ? AND kind = 'channel'").get(chatId) !== undefined;
}

/* ---------- Роли и права ---------- */

export function roleIn(chat: Chat, member: Member | null): ChannelRole | null {
  if (!member) return null;
  if (chat.createdBy === member.userId) return "owner";
  return member.admin ? "admin" : "subscriber";
}

export function rightsBits(chat: Chat, member: Member | null): number {
  const role = roleIn(chat, member);
  if (role === "owner") return ALL_RIGHTS;
  if (role === "admin") return member!.rights & ALL_RIGHTS;
  return 0;
}

export function rightsView(bits: number): ChannelRightsView {
  return {
    post: (bits & CHANNEL_RIGHT.post) !== 0,
    edit: (bits & CHANNEL_RIGHT.edit) !== 0,
    delete: (bits & CHANNEL_RIGHT.delete) !== 0,
    invite: (bits & CHANNEL_RIGHT.invite) !== 0,
    manage: (bits & CHANNEL_RIGHT.manage) !== 0,
  };
}

// Есть ли у пользователя право в канале (владелец — все).
export function hasRight(chat: Chat, userId: string, right: ChannelRightName): boolean {
  if (chat.kind !== "channel") return false;
  return (rightsBits(chat, memberOf(chat.id, userId)) & CHANNEL_RIGHT[right]) !== 0;
}

// Проверка права с готовым текстом отказа для пользователя.
export function requireRight(
  chat: Chat,
  userId: string,
  right: ChannelRightName,
  denied: string,
): { ok: true } | { ok: false; reason: string } {
  return hasRight(chat, userId, right) ? { ok: true } : { ok: false, reason: denied };
}

// Не слишком ли часто автор публикует: смотрим последние посты канала.
export function postingTooFast(chatId: string, userId: string): boolean {
  const since = Date.now() - 60_000;
  const rows = stmt("SELECT sender_id, timestamp FROM messages WHERE chat_id = ? ORDER BY seq DESC LIMIT ?").all(
    chatId,
    MAX_POSTS_PER_MINUTE,
  ) as { sender_id: string; timestamp: number }[];
  return rows.length >= MAX_POSTS_PER_MINUTE && rows.every((r) => r.sender_id === userId && r.timestamp > since);
}

export function subscribersCount(chatId: string): number {
  return (stmt("SELECT COUNT(*) AS n FROM chat_members WHERE chat_id = ?").get(chatId) as { n: number }).n;
}

export function isBannedFromChannel(chatId: string, userId: string): boolean {
  return stmt("SELECT 1 FROM channel_bans WHERE chat_id = ? AND user_id = ?").get(chatId, userId) !== undefined;
}

// Публичный, не заблокированный администрацией канал: его можно смотреть без вступления.
export function isPublicChannel(chatId: string): boolean {
  return (
    stmt(
      "SELECT 1 FROM channels WHERE chat_id = ? AND username IS NOT NULL AND banned = 0",
    ).get(chatId) !== undefined
  );
}

/* ---------- Проверка ввода ---------- */

function checkTitle(raw: string): { ok: true; value: string } | { ok: false; reason: string } {
  const value = raw.trim();
  if (!value) return { ok: false, reason: "Введите название канала" };
  if (value.length > MAX_CHANNEL_TITLE) {
    return { ok: false, reason: `Название — не длиннее ${MAX_CHANNEL_TITLE} символов` };
  }
  return { ok: true, value };
}

function checkDescription(raw: string): { ok: true; value: string } | { ok: false; reason: string } {
  const value = raw.trim();
  if (value.length > MAX_CHANNEL_DESCRIPTION) {
    return { ok: false, reason: `Описание — не длиннее ${MAX_CHANNEL_DESCRIPTION} символов` };
  }
  return { ok: true, value };
}

// Имя канала: латиница, цифры и «_», 5–32 символа, с буквы; свободно и не служебное.
// exceptChatId — свой канал при смене имени.
export function checkChannelUsername(
  raw: string,
  exceptChatId: string | null = null,
): { ok: true; value: string } | { ok: false; reason: string } {
  const value = normalizeUsername(raw);
  if (!CHANNEL_USERNAME.test(value)) {
    return { ok: false, reason: "Имя канала — от 5 до 32 символов: латиница, цифры и «_», первая — буква" };
  }
  if (RESERVED_USERNAMES.has(value) || userByUsername(value)) return { ok: false, reason: "Это имя занято" };
  const taken = stmt("SELECT chat_id FROM channels WHERE username = ?").get(value) as { chat_id: string } | undefined;
  if (taken && taken.chat_id !== exceptChatId) return { ok: false, reason: "Это имя занято" };
  return { ok: true, value };
}

export async function channelUsernameStatus(
  raw: string,
  exceptChatId: string | null,
): Promise<{ available: boolean; reason: string | null }> {
  const checked = read(() => checkChannelUsername(raw, exceptChatId));
  return checked.ok ? { available: true, reason: null } : { available: false, reason: checked.reason };
}

/* ---------- Создание и настройки ---------- */

export async function createChannel(
  userId: string,
  input: {
    title: string;
    description?: string;
    username?: string | null;
    avatar?: string | null;
    emoji?: string | null;
    color?: string | null;
    gradient?: number | null;
  },
): Promise<{ ok: true; chatId: string } | { ok: false; reason: string }> {
  const title = checkTitle(input.title);
  if (!title.ok) return title;
  const description = checkDescription(input.description ?? "");
  if (!description.ok) return description;
  if (input.avatar != null && !isAvatarDataUrl(input.avatar)) {
    return { ok: false, reason: "Файл аватарки слишком большой или не картинка" };
  }
  if (input.emoji != null && !isAvatarEmoji(input.emoji)) return { ok: false, reason: "Такой смайлик нельзя поставить" };
  if (input.color != null && !isAvatarColor(input.color)) return { ok: false, reason: "Неизвестный цвет" };
  if (input.gradient != null && !isAvatarGradientIndex(input.gradient)) return { ok: false, reason: "Неизвестный градиент" };

  const chatId = `chn:${randomBytes(8).toString("hex")}`;
  return write(() => {
    const owned = (
      stmt("SELECT COUNT(*) AS n FROM chats WHERE kind = 'channel' AND created_by = ?").get(userId) as { n: number }
    ).n;
    if (owned >= MAX_OWNED_CHANNELS) {
      return { ok: false as const, reason: `Можно создать не больше ${MAX_OWNED_CHANNELS} каналов` };
    }
    let username: string | null = null;
    if (input.username != null && input.username.trim() !== "") {
      const checked = checkChannelUsername(input.username);
      if (!checked.ok) return checked;
      username = checked.value;
    }
    insertChat({
      id: chatId,
      kind: "channel",
      title: title.value,
      avatar: input.avatar ?? null,
      emoji: input.emoji ?? null,
      color: input.color ?? (input.avatar ? null : AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)]),
      gradient: input.gradient ?? null,
      createdBy: userId,
      createdAt: Date.now(),
    });
    stmt("INSERT INTO channels (chat_id, username, description, search_text) VALUES (?, ?, ?, ?)").run(
      chatId,
      username,
      description.value,
      searchKey(title.value, description.value),
    );
    addMember(chatId, userId, { admin: true, rights: ALL_RIGHTS });
    return { ok: true as const, chatId };
  });
}

export type ChannelPatch = {
  title?: string;
  description?: string;
  username?: string | null;
  avatar?: string | null;
  emoji?: string | null;
  color?: string | null;
  gradient?: number | null;
  signatures?: boolean;
  protectedContent?: boolean;
};

export async function updateChannel(
  chatId: string,
  userId: string,
  patch: ChannelPatch,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  return write(() => {
    const chat = chatById(chatId);
    if (!chat || chat.kind !== "channel" || !memberOf(chatId, userId)) return { ok: false as const, reason: "Канал не найден" };
    const allowed = requireRight(chat, userId, "manage", "Менять канал может только админ с таким правом");
    if (!allowed.ok) return allowed;

    const next = { ...chat };
    const meta = channelMeta(chatId)!;
    let description = meta.description;
    let username = meta.username;

    if (patch.title !== undefined) {
      const title = checkTitle(patch.title);
      if (!title.ok) return title;
      next.title = title.value;
    }
    if (patch.description !== undefined) {
      const checked = checkDescription(patch.description);
      if (!checked.ok) return checked;
      description = checked.value;
    }
    if (patch.username !== undefined) {
      if (patch.username === null || patch.username.trim() === "") {
        username = null;
      } else {
        const checked = checkChannelUsername(patch.username, chatId);
        if (!checked.ok) return checked;
        username = checked.value;
      }
    }
    if (patch.avatar !== undefined) {
      if (patch.avatar !== null && !isAvatarDataUrl(patch.avatar)) {
        return { ok: false as const, reason: "Файл аватарки слишком большой или не картинка" };
      }
      next.avatar = patch.avatar;
    }
    if (patch.emoji !== undefined) {
      if (patch.emoji !== null && !isAvatarEmoji(patch.emoji)) return { ok: false as const, reason: "Такой смайлик нельзя поставить" };
      next.emoji = patch.emoji;
    }
    if (patch.color !== undefined) {
      if (patch.color !== null && !isAvatarColor(patch.color)) return { ok: false as const, reason: "Неизвестный цвет" };
      next.color = patch.color;
    }
    if (patch.gradient !== undefined) {
      if (patch.gradient !== null && !isAvatarGradientIndex(patch.gradient)) return { ok: false as const, reason: "Неизвестный градиент" };
      next.gradient = patch.gradient;
    }

    stmt("UPDATE chats SET title = ?, avatar = ?, emoji = ?, color = ?, gradient = ? WHERE id = ?").run(
      next.title,
      next.avatar,
      next.emoji,
      next.color,
      next.gradient,
      chatId,
    );
    stmt(
      "UPDATE channels SET username = ?, description = ?, signatures = ?, protected = ?, search_text = ? WHERE chat_id = ?",
    ).run(
      username,
      description,
      (patch.signatures ?? meta.signatures) ? 1 : 0,
      (patch.protectedContent ?? meta.protectedContent) ? 1 : 0,
      searchKey(next.title ?? "", description),
      chatId,
    );
    return { ok: true as const };
  });
}

/* ---------- Подписка ---------- */

// Подписать: участник с прочитанной лентой (старые посты не считаются новыми).
function subscribe(chatId: string, userId: string): { ok: true } | { ok: false; reason: string } {
  if (isBannedFromChannel(chatId, userId)) return { ok: false, reason: "Вас удалили из этого канала" };
  if (subscribersCount(chatId) >= MAX_CHANNEL_SUBSCRIBERS) {
    return { ok: false, reason: `В канале уже ${MAX_CHANNEL_SUBSCRIBERS} подписчиков` };
  }
  addMember(chatId, userId, { readSeq: maxSeqOf(chatId) });
  return { ok: true };
}

// Вступление в канал по ссылке-приглашению (см. group-extras.joinByInvite).
export function subscribeByInvite(chatId: string, userId: string): { ok: true } | { ok: false; reason: string } {
  return subscribe(chatId, userId);
}

export type ChannelPreview = {
  chatId: string;
  username: string;
  title: string;
  description: string;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  subscribers: number;
  isMember: boolean;
};

type PreviewRow = {
  chat_id: string;
  username: string;
  title: string | null;
  description: string;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  subscribers: number;
  is_member: number;
};

const PREVIEW_SELECT = `
  SELECT ch.chat_id, ch.username, c.title, ch.description, c.avatar, c.emoji, c.color, c.gradient,
    (SELECT COUNT(*) FROM chat_members x WHERE x.chat_id = c.id) AS subscribers,
    EXISTS (SELECT 1 FROM chat_members me WHERE me.chat_id = c.id AND me.user_id = ?) AS is_member
  FROM channels ch JOIN chats c ON c.id = ch.chat_id`;

function mapPreview(row: PreviewRow): ChannelPreview {
  return {
    chatId: row.chat_id,
    username: row.username,
    title: row.title ?? "Канал",
    description: row.description,
    avatar: row.avatar,
    emoji: row.emoji,
    color: row.color,
    gradient: row.gradient,
    subscribers: row.subscribers,
    isMember: row.is_member === 1,
  };
}

export async function channelByUsername(rawUsername: string, userId: string): Promise<ChannelPreview | null> {
  const username = normalizeUsername(rawUsername);
  if (!CHANNEL_USERNAME.test(username)) return null;
  return read(() => {
    const row = stmt(`${PREVIEW_SELECT} WHERE ch.username = ? AND ch.banned = 0`).get(userId, username) as
      | PreviewRow
      | undefined;
    return row ? mapPreview(row) : null;
  });
}

export async function joinChannel(
  rawUsername: string,
  userId: string,
): Promise<{ ok: true; chatId: string } | { ok: false; reason: string }> {
  const username = normalizeUsername(rawUsername);
  return write(() => {
    const row = stmt("SELECT chat_id FROM channels WHERE username = ? AND banned = 0").get(username) as
      | { chat_id: string }
      | undefined;
    if (!row) return { ok: false as const, reason: "Канал не найден" };
    if (memberOf(row.chat_id, userId)) return { ok: true as const, chatId: row.chat_id };
    const joined = subscribe(row.chat_id, userId);
    return joined.ok ? { ok: true as const, chatId: row.chat_id } : joined;
  });
}

export async function leaveChannel(chatId: string, userId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  return write(() => {
    const chat = chatById(chatId);
    if (!chat || chat.kind !== "channel" || !memberOf(chatId, userId)) return { ok: false as const, reason: "Канал не найден" };
    if (chat.createdBy === userId) {
      return { ok: false as const, reason: "Владелец не может выйти: передайте канал другому или удалите его" };
    }
    stmt("DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?").run(chatId, userId);
    return { ok: true as const };
  });
}

export async function deleteChannel(chatId: string, userId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  return write(() => {
    const chat = chatById(chatId);
    if (!chat || chat.kind !== "channel" || !memberOf(chatId, userId)) return { ok: false as const, reason: "Канал не найден" };
    if (chat.createdBy !== userId) return { ok: false as const, reason: "Удалить канал может только владелец" };
    deleteChat(chatId);
    return { ok: true as const };
  });
}

// Владелец аккаунта удалил его: канал переходит старшему админу, а если
// админов больше нет — удаляется. Внутри write().
export function releaseOwnedChannel(chatId: string, ownerId: string): void {
  const next = stmt(
    "SELECT user_id FROM chat_members WHERE chat_id = ? AND user_id <> ? AND admin = 1 ORDER BY rowid LIMIT 1",
  ).get(chatId, ownerId) as { user_id: string } | undefined;
  if (!next) {
    deleteChat(chatId);
    return;
  }
  stmt("UPDATE chats SET created_by = ? WHERE id = ?").run(next.user_id, chatId);
  stmt("UPDATE chat_members SET admin = 1, rights = ? WHERE chat_id = ? AND user_id = ?").run(ALL_RIGHTS, chatId, next.user_id);
}

/* ---------- Админы и подписчики ---------- */

export async function setChannelAdmin(
  chatId: string,
  userId: string,
  memberId: string,
  admin: boolean,
  rights?: Partial<ChannelRightsView>,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  return write(() => {
    const chat = chatById(chatId);
    if (!chat || chat.kind !== "channel" || !memberOf(chatId, userId)) return { ok: false as const, reason: "Канал не найден" };
    if (chat.createdBy !== userId) return { ok: false as const, reason: "Назначать админов может только владелец" };
    if (memberId === chat.createdBy) return { ok: false as const, reason: "Права владельца изменить нельзя" };
    if (!memberOf(chatId, memberId)) return { ok: false as const, reason: "Подписчик не найден" };
    let bits = 0;
    if (admin) {
      bits = DEFAULT_ADMIN_RIGHTS;
      if (rights) {
        bits = 0;
        for (const name of Object.keys(CHANNEL_RIGHT) as ChannelRightName[]) {
          if (rights[name] === true) bits |= CHANNEL_RIGHT[name];
        }
      }
      if (bits === 0) return { ok: false as const, reason: "Выберите хотя бы одно право" };
    }
    stmt("UPDATE chat_members SET admin = ?, rights = ? WHERE chat_id = ? AND user_id = ?").run(
      admin ? 1 : 0,
      bits,
      chatId,
      memberId,
    );
    return { ok: true as const };
  });
}

// Передать канал другому участнику: прежний владелец остаётся админом.
export async function transferChannel(
  chatId: string,
  userId: string,
  memberId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  return write(() => {
    const chat = chatById(chatId);
    if (!chat || chat.kind !== "channel" || !memberOf(chatId, userId)) return { ok: false as const, reason: "Канал не найден" };
    if (chat.createdBy !== userId) return { ok: false as const, reason: "Передать канал может только владелец" };
    if (memberId === userId) return { ok: false as const, reason: "Вы уже владелец" };
    if (!memberOf(chatId, memberId)) return { ok: false as const, reason: "Подписчик не найден" };
    const owned = (
      stmt("SELECT COUNT(*) AS n FROM chats WHERE kind = 'channel' AND created_by = ?").get(memberId) as { n: number }
    ).n;
    if (owned >= MAX_OWNED_CHANNELS) {
      return { ok: false as const, reason: "У этого человека уже максимум своих каналов" };
    }
    stmt("UPDATE chats SET created_by = ? WHERE id = ?").run(memberId, chatId);
    stmt("UPDATE chat_members SET admin = 1, rights = ? WHERE chat_id = ? AND user_id IN (?, ?)").run(
      ALL_RIGHTS,
      chatId,
      memberId,
      userId,
    );
    return { ok: true as const };
  });
}

// Удалить подписчика из канала: он попадает в чёрный список и не вернётся
// ни по ссылке, ни через поиск, пока его не вернут (unban). Админа удаляет только владелец.
export async function removeChannelMember(
  chatId: string,
  userId: string,
  memberId: string,
  unban = false,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  return write(() => {
    const chat = chatById(chatId);
    if (!chat || chat.kind !== "channel" || !memberOf(chatId, userId)) return { ok: false as const, reason: "Канал не найден" };
    const allowed = requireRight(chat, userId, "manage", "Управлять подписчиками может только админ с таким правом");
    if (!allowed.ok) return allowed;
    if (unban) {
      stmt("DELETE FROM channel_bans WHERE chat_id = ? AND user_id = ?").run(chatId, memberId);
      return { ok: true as const };
    }
    if (memberId === userId) return { ok: false as const, reason: "Себя нельзя удалить — выйдите из канала" };
    const target = memberOf(chatId, memberId);
    if (!target) return { ok: false as const, reason: "Подписчик не найден" };
    if (memberId === chat.createdBy) return { ok: false as const, reason: "Владельца удалить нельзя" };
    if (target.admin && chat.createdBy !== userId) {
      return { ok: false as const, reason: "Админа может удалить только владелец" };
    }
    stmt("DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?").run(chatId, memberId);
    stmt("INSERT OR IGNORE INTO channel_bans (chat_id, user_id, created_at) VALUES (?, ?, ?)").run(chatId, memberId, Date.now());
    return { ok: true as const };
  });
}

export type ChannelPerson = {
  id: string;
  username: string | null;
  fullName: string | null;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  role: ChannelRole | null; // null — в чёрном списке
  rights: ChannelRightsView | null;
};

// Люди канала для админов, постранично: подписчики, админы или чёрный список.
export async function channelPeople(
  chatId: string,
  userId: string,
  filter: "subscribers" | "admins" | "banned",
  offset: number,
  limit: number,
): Promise<{ ok: true; people: ChannelPerson[]; total: number } | { ok: false; reason: string }> {
  return read(() => {
    const chat = chatById(chatId);
    const me = chat ? memberOf(chatId, userId) : null;
    if (!chat || chat.kind !== "channel" || !me) return { ok: false as const, reason: "Канал не найден" };
    if (!me.admin) return { ok: false as const, reason: "Список видят только админы" };
    const take = Math.min(Math.max(Math.floor(limit) || MEMBERS_PAGE, 1), 100);
    const skip = Math.max(Math.floor(offset) || 0, 0);

    let ids: { user_id: string; admin: number; rights: number }[];
    let total: number;
    if (filter === "banned") {
      ids = (
        stmt("SELECT user_id, 0 AS admin, 0 AS rights FROM channel_bans WHERE chat_id = ? ORDER BY rowid DESC LIMIT ? OFFSET ?").all(
          chatId,
          take,
          skip,
        ) as typeof ids
      );
      total = (stmt("SELECT COUNT(*) AS n FROM channel_bans WHERE chat_id = ?").get(chatId) as { n: number }).n;
    } else {
      const adminsOnly = filter === "admins" ? 1 : 0;
      const where = adminsOnly ? "AND admin = 1" : "AND admin = 0";
      ids = stmt(`SELECT user_id, admin, rights FROM chat_members WHERE chat_id = ? ${where} ORDER BY rowid LIMIT ? OFFSET ?`).all(
        chatId,
        take,
        skip,
      ) as typeof ids;
      total = (stmt(`SELECT COUNT(*) AS n FROM chat_members WHERE chat_id = ? ${where}`).get(chatId) as { n: number }).n;
    }
    const users = usersByIds(ids.map((r) => r.user_id));
    const people = ids.map((r) => {
      const u = users.get(r.user_id);
      const role: ChannelRole | null =
        filter === "banned" ? null : r.user_id === chat.createdBy ? "owner" : r.admin === 1 ? "admin" : "subscriber";
      return {
        id: r.user_id,
        username: u?.username ?? null,
        fullName: u ? fullName(u.firstName, u.lastName) || null : null,
        avatar: u?.avatar ?? null,
        emoji: u?.emoji ?? null,
        color: u?.color ?? null,
        gradient: u?.gradient ?? null,
        role,
        rights: role === "owner" ? rightsView(ALL_RIGHTS) : role === "admin" ? rightsView(r.rights & ALL_RIGHTS) : null,
      };
    });
    return { ok: true as const, people, total };
  });
}

/* ---------- Поиск ---------- */

export async function searchChannels(userId: string, query: string): Promise<ChannelPreview[]> {
  const q = query.trim().replace(/^@/, "").toLowerCase();
  if (q.length < 2) return [];
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return read(() => {
    const rows = stmt(`${PREVIEW_SELECT}
      WHERE ch.username IS NOT NULL AND ch.banned = 0
        AND (ch.username LIKE ? ESCAPE '\\' OR ch.search_text LIKE ? ESCAPE '\\')
      ORDER BY (ch.username = ?) DESC, (ch.username LIKE ? ESCAPE '\\') DESC, subscribers DESC
      LIMIT ?`).all(
      userId,
      like,
      like,
      q,
      `${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`,
      SEARCH_LIMIT,
    ) as PreviewRow[];
    return rows.map(mapPreview);
  });
}

/* ---------- Просмотры постов ---------- */

// Отметить просмотры постов подписчиком (каждый человек — один раз на пост).
export async function recordViews(
  chatId: string,
  userId: string,
  messageIds: unknown,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!Array.isArray(messageIds) || messageIds.length > MAX_VIEW_IDS || messageIds.some((id) => typeof id !== "string")) {
    return { ok: false, reason: "Некорректный запрос" };
  }
  const ids = [...new Set(messageIds as string[])];
  return write(() => {
    const chat = chatById(chatId);
    if (!chat || chat.kind !== "channel" || !memberOf(chatId, userId)) return { ok: false as const, reason: "Канал не найден" };
    if (ids.length === 0) return { ok: true as const };
    const posts = stmt(
      "SELECT id FROM messages WHERE chat_id = ? AND sender_id <> ? AND id IN (SELECT value FROM json_each(?))",
    ).all(chatId, userId, idList(ids)) as { id: string }[];
    const insert = stmt("INSERT OR IGNORE INTO message_views (message_id, user_id) VALUES (?, ?)");
    const bump = stmt("UPDATE messages SET views = views + 1 WHERE id = ?");
    for (const post of posts) {
      if (insert.run(post.id, userId).changes > 0) bump.run(post.id);
    }
    return { ok: true as const };
  });
}
