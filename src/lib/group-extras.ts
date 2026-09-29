import { randomBytes } from "node:crypto";
import { channelMeta, hasRight, subscribeByInvite, subscribersCount } from "./channels";
import { idList, stmt, write, type Attachment, type ChatKind } from "./db";
import { isBlockedBetween } from "./moderation";
import { fullName } from "./phone";
import { SAVED_TITLE } from "./saved";
import { SUPPORT_USER_ID, SUPPORT_DISPLAY_NAME } from "./support";
import { SYSTEM_TITLE } from "./system-notices";
import {
  addMember,
  chatById,
  companionOf,
  memberIdsOf,
  memberOf,
  messageIn,
  usersByIds,
} from "./rows";
import { attachmentLabel } from "./chat-extras";

/*
  Группы: кто может добавлять человека в группы, ссылки-приглашения,
  «кто прочитал» и упоминания @логин. Плюс поиск сразу по всем чатам.
  Контракт с приложением — docs/api.md.
*/

export const MAX_GROUP_MEMBERS = 50;

/* ---------- Кто может добавлять в группы ---------- */

export type GroupInvitePolicy = "everyone" | "contacts" | "nobody";
const POLICIES: GroupInvitePolicy[] = ["everyone", "contacts", "nobody"];

export function isGroupInvitePolicy(value: unknown): value is GroupInvitePolicy {
  return typeof value === "string" && (POLICIES as string[]).includes(value);
}

export function groupInvitePolicyOf(userId: string): GroupInvitePolicy {
  const row = stmt("SELECT group_invites FROM users WHERE id = ?").get(userId) as { group_invites: string } | undefined;
  return isGroupInvitePolicy(row?.group_invites) ? row.group_invites : "everyone";
}

export function setGroupInvitePolicy(userId: string, policy: GroupInvitePolicy): void {
  write(() => {
    stmt("UPDATE users SET group_invites = ? WHERE id = ?").run(policy, userId);
  });
}

// Может ли adder добавить target в группу. Блокировка в любую сторону —
// нельзя (раньше заблокированный мог добавить вас в группу и писать там).
export function canAddToGroup(adderId: string, targetId: string): boolean {
  if (adderId === targetId) return true;
  if (isBlockedBetween(adderId, targetId)) return false;
  const policy = groupInvitePolicyOf(targetId);
  if (policy === "everyone") return true;
  if (policy === "nobody") return false;
  // «Только контакты»: target сам добавил adder в свои контакты.
  return stmt("SELECT 1 FROM contacts WHERE user_id = ? AND contact_id = ?").get(targetId, adderId) !== undefined;
}

/* ---------- Ссылки-приглашения ---------- */

const INVITE_CODE = /^[A-Za-z0-9_-]{8,32}$/;

export function isInviteCode(code: string): boolean {
  return INVITE_CODE.test(code);
}

function newInviteCode(): string {
  return randomBytes(9).toString("base64url");
}

export function inviteCodeOf(chatId: string): string | null {
  const row = stmt("SELECT code FROM group_links WHERE chat_id = ?").get(chatId) as { code: string } | undefined;
  return row?.code ?? null;
}

// Ссылка группы (создаётся при первом запросе); reset — старая перестаёт
// работать, выдаётся новая. Только админ.
export async function groupInviteLink(
  chatId: string,
  userId: string,
  reset: boolean,
): Promise<{ ok: true; code: string } | { ok: false; reason: string }> {
  return write(() => {
    const chat = chatById(chatId);
    if (!chat || (chat.kind !== "group" && chat.kind !== "channel")) {
      return { ok: false as const, reason: "Группа не найдена" };
    }
    const member = memberOf(chatId, userId);
    if (!member) return { ok: false as const, reason: "Вы не участник этой группы" };
    if (chat.kind === "channel") {
      // Ссылку канала создаёт админ с правом «приглашать».
      if (!hasRight(chat, userId, "invite")) return { ok: false as const, reason: "Ссылкой управляет только админ" };
    } else if (!member.admin) {
      return { ok: false as const, reason: "Ссылкой управляет только админ" };
    }
    const existing = inviteCodeOf(chatId);
    if (existing && !reset) return { ok: true as const, code: existing };
    const code = newInviteCode();
    stmt("DELETE FROM group_links WHERE chat_id = ?").run(chatId);
    stmt("INSERT INTO group_links (code, chat_id, created_by, created_at) VALUES (?, ?, ?, ?)").run(
      code,
      chatId,
      userId,
      Date.now(),
    );
    return { ok: true as const, code };
  });
}

export type InvitePreview = {
  // group | channel: приложение по нему рисует «Вступить в группу / подписаться».
  kind: "group" | "channel";
  description: string | null;
  code: string;
  chatId: string;
  title: string;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  membersCount: number;
  isMember: boolean;
};

function chatIdByCode(code: string): string | null {
  if (!isInviteCode(code)) return null;
  const row = stmt("SELECT chat_id FROM group_links WHERE code = ?").get(code) as { chat_id: string } | undefined;
  return row?.chat_id ?? null;
}

export async function invitePreview(code: string, userId: string): Promise<InvitePreview | null> {
  const chatId = chatIdByCode(code);
  const chat = chatId ? chatById(chatId) : null;
  if (!chat || (chat.kind !== "group" && chat.kind !== "channel")) return null;
  const meta = chat.kind === "channel" ? channelMeta(chat.id) : null;
  if (chat.kind === "channel" && (!meta || meta.banned)) return null;
  return {
    kind: chat.kind,
    description: meta ? meta.description : null,
    code,
    chatId: chat.id,
    title: chat.title ?? (chat.kind === "channel" ? "Канал" : "Группа"),
    avatar: chat.avatar,
    emoji: chat.emoji,
    color: chat.color,
    gradient: chat.gradient,
    membersCount: chat.kind === "channel" ? subscribersCount(chat.id) : memberIdsOf(chat.id).length,
    isMember: memberOf(chat.id, userId) !== null,
  };
}

export async function joinByInvite(
  code: string,
  userId: string,
): Promise<{ ok: true; chatId: string } | { ok: false; reason: string }> {
  return write(() => {
    const chatId = chatIdByCode(code);
    const chat = chatId ? chatById(chatId) : null;
    if (!chat || (chat.kind !== "group" && chat.kind !== "channel")) {
      return { ok: false as const, reason: "Ссылка недействительна — попросите у админа новую" };
    }
    if (chat.kind === "channel") {
      if (channelMeta(chat.id)?.banned) {
        return { ok: false as const, reason: "Ссылка недействительна — попросите у админа новую" };
      }
      if (memberOf(chat.id, userId)) return { ok: true as const, chatId: chat.id };
      const joined = subscribeByInvite(chat.id, userId);
      return joined.ok ? { ok: true as const, chatId: chat.id } : joined;
    }
    if (memberOf(chat.id, userId)) return { ok: true as const, chatId: chat.id };
    if (memberIdsOf(chat.id).length >= MAX_GROUP_MEMBERS) {
      return { ok: false as const, reason: `В группе уже ${MAX_GROUP_MEMBERS} участников` };
    }
    addMember(chat.id, userId);
    return { ok: true as const, chatId: chat.id };
  });
}

/* ---------- Кто прочитал ---------- */

export type ReaderView = {
  username: string;
  fullName: string | null;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
};

// Кто из участников дочитал до сообщения. Видит только автор сообщения.
export async function messageReaders(
  chatId: string,
  messageId: string,
  userId: string,
): Promise<{ ok: true; readers: ReaderView[]; total: number } | { ok: false; reason: string; status: number }> {
  if (!memberOf(chatId, userId)) return { ok: false, reason: "Чат не найден", status: 404 };
  const message = messageIn(chatId, messageId);
  if (!message) return { ok: false, reason: "Сообщение не найдено", status: 404 };
  if (chatById(chatId)?.kind === "channel") {
    return { ok: false, reason: "В каналах нет отметок «прочитано» — только просмотры", status: 403 };
  }
  if (message.senderId !== userId) return { ok: false, reason: "Это видно только автору сообщения", status: 403 };
  const rows = stmt(
    "SELECT user_id, read_seq FROM chat_members WHERE chat_id = ? AND user_id <> ? ORDER BY rowid",
  ).all(chatId, userId) as { user_id: string; read_seq: number }[];
  const others = rows.filter((r) => r.user_id !== SUPPORT_USER_ID);
  const readIds = others.filter((r) => r.read_seq >= message.seq).map((r) => r.user_id);
  const users = usersByIds(readIds);
  const readers = readIds
    .map((id) => users.get(id))
    .filter((u) => u !== undefined && typeof u.username === "string")
    .map((u) => ({
      username: u!.username!,
      fullName: fullName(u!.firstName, u!.lastName) || null,
      avatar: u!.avatar,
      emoji: u!.emoji,
      color: u!.color,
      gradient: u!.gradient,
    }));
  return { ok: true, readers, total: others.length };
}

/* ---------- Упоминания @логин ---------- */

const MENTION = /(^|[^A-Za-z0-9_@])@([A-Za-z0-9_]{3,20})(?![A-Za-z0-9_])/g;

// Логины, упомянутые в тексте (в нижнем регистре, без повторов).
export function mentionedUsernames(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(MENTION)) found.add(match[2].toLowerCase());
  return [...found];
}

export function mentionsUsername(text: string, username: string | null): boolean {
  if (!username) return false;
  return mentionedUsernames(text).includes(username.toLowerCase());
}

// Кого из участников группы упомянули (id). В личке и прочих чатах — никого:
// там уведомление и так приходит.
export function mentionedMemberIds(chatId: string, senderId: string, text: string): Set<string> {
  const names = mentionedUsernames(text);
  if (names.length === 0) return new Set();
  const chat = chatById(chatId);
  if (!chat || chat.kind !== "group") return new Set();
  const rows = stmt(`
    SELECT u.id FROM chat_members m JOIN users u ON u.id = m.user_id
    WHERE m.chat_id = ? AND m.user_id <> ? AND u.username IN (SELECT value FROM json_each(?))`).all(
    chatId,
    senderId,
    idList(names),
  ) as { id: string }[];
  return new Set(rows.map((r) => r.id));
}

// Непрочитанные сообщения группы, где упомянут пользователь.
export function unreadMentions(chatId: string, userId: string, username: string | null, readSeq: number): number {
  if (!username) return 0;
  const rows = stmt(
    "SELECT text FROM messages WHERE chat_id = ? AND seq > ? AND sender_id <> ? AND text LIKE ?",
  ).all(chatId, readSeq, userId, `%@${username}%`) as { text: string }[];
  return rows.filter((r) => mentionsUsername(r.text, username)).length;
}

/* ---------- Поиск по всем чатам ---------- */

export type GlobalSearchHit = {
  chatId: string;
  chatKind: ChatKind;
  chatName: string;
  id: string;
  text: string;
  sender: string;
  isOwn: boolean;
  timestamp: number;
  attachment: Attachment["kind"] | null;
  // Сколько сообщений в чате после найденного (как у поиска по чату).
  fromEnd: number;
};

const GLOBAL_SEARCH_LIMIT = 50;
// Больше этого сообщений подряд не просматриваем: поиск не должен
// занимать сервер надолго на огромной истории.
const GLOBAL_SEARCH_SCAN = 60_000;
const SNIPPET = 160;

type GlobalRow = {
  seq: number;
  id: string;
  chat_id: string;
  sender_id: string;
  text: string;
  timestamp: number;
  att_kind: string | null;
  att_name: string | null;
  att_round: number;
  transcript: string | null;
};

export async function searchAllChats(userId: string, query: string): Promise<GlobalSearchHit[]> {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];

  const found: GlobalRow[] = [];
  let scanned = 0;
  for (const row of stmt(`
    SELECT m.seq, m.id, m.chat_id, m.sender_id, m.text, m.timestamp, m.att_kind, m.att_name, m.att_round, m.transcript
    FROM messages m JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ?
    WHERE NOT EXISTS (SELECT 1 FROM channels b WHERE b.chat_id = m.chat_id AND b.banned = 1)
    ORDER BY m.seq DESC`).iterate(userId) as IterableIterator<GlobalRow>) {
    if (++scanned > GLOBAL_SEARCH_SCAN) break;
    const haystack = [row.text, row.att_name ?? "", row.transcript ?? ""].join("\n").toLowerCase();
    if (haystack.includes(q)) {
      found.push(row);
      if (found.length >= GLOBAL_SEARCH_LIMIT) break;
    }
  }
  if (found.length === 0) return [];

  const chatIds = [...new Set(found.map((r) => r.chat_id))];
  const names = chatNames(chatIds, userId);
  const users = usersByIds(found.map((r) => r.sender_id));
  const countAfter = stmt("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ? AND seq > ?");

  return found.map((row) => {
    const attachment = row.att_kind ? { kind: row.att_kind as Attachment["kind"], round: row.att_round === 1 } : null;
    const text = row.text || row.transcript || attachmentLabel(attachment);
    const at = text.toLowerCase().indexOf(q);
    const start = at > 60 ? at - 40 : 0;
    const tail = text.slice(start);
    const info = names.get(row.chat_id) ?? { kind: "dm" as ChatKind, name: "Чат" };
    const sender = users.get(row.sender_id);
    return {
      chatId: row.chat_id,
      chatKind: info.kind,
      chatName: info.name,
      id: row.id,
      text: (start > 0 ? "…" : "") + (tail.length > SNIPPET ? tail.slice(0, SNIPPET) + "…" : tail),
      sender: row.sender_id === SUPPORT_USER_ID ? SUPPORT_DISPLAY_NAME : (sender?.username ?? "Пользователь"),
      isOwn: row.sender_id === userId,
      timestamp: row.timestamp,
      attachment: attachment?.kind ?? null,
      fromEnd: (countAfter.get(row.chat_id, row.seq) as { n: number }).n,
    };
  });
}

// Название чата для выдачи поиска: собеседник, группа или служебный чат.
function chatNames(chatIds: string[], userId: string): Map<string, { kind: ChatKind; name: string }> {
  const result = new Map<string, { kind: ChatKind; name: string }>();
  const companions = new Map<string, string>();
  for (const id of chatIds) {
    const chat = chatById(id);
    if (!chat) continue;
    if (chat.kind === "group") result.set(id, { kind: "group", name: chat.title ?? "Группа" });
    else if (chat.kind === "channel") result.set(id, { kind: "channel", name: chat.title ?? "Канал" });
    else if (chat.kind === "saved") result.set(id, { kind: "saved", name: SAVED_TITLE });
    else if (chat.kind === "system") result.set(id, { kind: "system", name: SYSTEM_TITLE });
    else {
      const other = companionOf(id, userId);
      if (other) companions.set(id, other);
    }
  }
  const users = usersByIds(companions.values());
  for (const [chatId, otherId] of companions) {
    const other = users.get(otherId);
    const name =
      otherId === SUPPORT_USER_ID
        ? SUPPORT_DISPLAY_NAME
        : other
          ? fullName(other.firstName, other.lastName) || other.username || "Пользователь"
          : "Пользователь";
    result.set(chatId, { kind: "dm", name });
  }
  return result;
}
