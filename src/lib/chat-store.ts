import { randomBytes } from "node:crypto";
import {
  clearTyping,
  idList,
  markTyping,
  read,
  stmt,
  typingActivityIn,
  write,
  type TypingKind,
  type Attachment,
  type Chat,
  type Message,
  type MessageButton,
  type User,
} from "./db";
import {
  AVATAR_COLORS,
  isAvatarColor,
  isAvatarDataUrl,
  isAvatarEmoji,
  isAvatarGradientIndex,
  isScriptableImage,
} from "./palette";
import { SAVED_EMOJI, SAVED_GRADIENT, SAVED_TITLE, savedChatId } from "./saved";
import { ASSISTANT_PROFILE, SUPPORT_USER_ID, SUPPORT_USERNAME } from "./support";
import {
  ensureSystemChat,
  SYSTEM_EMOJI,
  SYSTEM_GRADIENT,
  SYSTEM_SENDER_ID,
  SYSTEM_SENDER_NAME,
  SYSTEM_TITLE,
  systemChatId,
} from "./system-notices";
import { MAX_ASSISTANT_PROMPT_LENGTH } from "./assistant";
import { blockReason } from "./moderation";
import { canAddToGroup, inviteCodeOf, unreadMentions } from "./group-extras";
import {
  CHANNEL_RIGHT,
  channelMeta,
  hasRight,
  isBannedFromChannel,
  isChannel,
  isPublicChannel,
  MAX_CHANNEL_POST_LENGTH,
  MAX_CHANNEL_SUBSCRIBERS,
  postingTooFast,
  requireRight,
  rightsBits,
  rightsView,
  roleIn,
  subscribersCount,
  type ChannelRightsView,
  type ChannelRole,
} from "./channels";
import type { Lang } from "./i18n";
import { fullName } from "./phone";
import { enqueueEditedForBots, BOTFATHER_ID } from "./bot-updates";
import { botByUserId, BOTFATHER_COMMANDS, type BotCommand } from "./bots";
import { presenceFor } from "./privacy";
import {
  addMember,
  chatById,
  companionOf,
  deleteChat,
  deleteMessages,
  insertChat,
  insertMessage,
  isMember,
  lastMessageOf,
  mapMessage,
  markChatRead,
  maxSeqOf,
  memberChat,
  memberIdsOf,
  memberOf,
  membersOf,
  messageIn,
  messagesByIds,
  normalizeUsername,
  othersReadSeq,
  removeMember,
  saveMedia,
  unreadCount,
  userById,
  userByUsername,
  usersByIds,
  type MessageRow,
} from "./rows";
import {
  announceAll,
  attachmentLabel,
  deliverDue,
  foldersFor,
  MIN_SCHEDULE_AHEAD_MS,
  pinnedViews,
  prefsOf,
  recipientsOf,
  scheduledOf,
  scheduledView,
  scheduleMessage,
  type FolderView,
  type PinnedView,
  type ScheduledView,
} from "./chat-extras";

export const MAX_MESSAGE_LENGTH = 4096;
// Первичная отсечка до разбора чата: самый длинный из лимитов (пост канала).
// Считается при вызове, а не при загрузке модуля: assistant.ts импортирует этот файл по кругу.
const maxAnyTextLength = () => Math.max(MAX_MESSAGE_LENGTH, MAX_CHANNEL_POST_LENGTH, MAX_ASSISTANT_PROMPT_LENGTH);
// Сколько текста сообщения уходит в превью списка чатов и в уведомление.
export const PREVIEW_LENGTH = 200;
const REPLY_SNIPPET_LENGTH = 120;
const MAX_IMAGE_BYTES = 1_500_000; // лимит data-URL фото после сжатия
const MAX_VIDEO_BYTES = 6_000_000; // лимит data-URL видео
const MAX_AUDIO_BYTES = 1_500_000; // голосовое: opus/aac ~1.5 МБ хватает на пару минут

// Ограниченный набор реакций: ничего нельзя передать мимо списка.
const ALLOWED_EMOJI = new Set(["👍", "❤️", "😂", "😮", "😢", "🔥", "🎉"]);

// Вложение из запроса, уже проверенное, но ещё не сохранённое в media.
type IncomingAttachment = {
  kind: Attachment["kind"];
  dataUrl: string;
  name: string;
  width?: number;
  height?: number;
  round?: boolean;
};

// Проверка вложения: только image/video/audio data-URL в разумном лимите.
function validateAttachment(
  a: unknown,
): { ok: true; value: IncomingAttachment | null } | { ok: false; reason: string } {
  if (a === null || a === undefined) return { ok: true, value: null };
  if (typeof a !== "object") return { ok: false, reason: "Некорректное вложение" };
  const { kind, dataUrl, name, width, height, round } = a as Record<string, unknown>;
  if (kind !== "image" && kind !== "video" && kind !== "audio") {
    return { ok: false, reason: "Только фото, видео или голосовое" };
  }
  if (typeof dataUrl !== "string" || !dataUrl.startsWith(`data:${kind}/`) || isScriptableImage(dataUrl)) {
    return { ok: false, reason: "Некорректный файл" };
  }
  const limit =
    kind === "image" ? MAX_IMAGE_BYTES : kind === "video" ? MAX_VIDEO_BYTES : MAX_AUDIO_BYTES;
  if (dataUrl.length > limit) {
    return {
      ok: false,
      reason:
        kind === "image"
          ? "Фото слишком большое"
          : kind === "video"
            ? "Видео больше 4 МБ"
            : "Голосовое слишком длинное",
    };
  }
  return {
    ok: true,
    value: {
      kind,
      dataUrl,
      name: typeof name === "string" ? name.slice(0, 120) : "файл",
      ...(kind !== "audio" && isDimension(width) && isDimension(height) ? { width, height } : {}),
      ...(kind === "video" && round === true ? { round: true } : {}),
    },
  };
}

// Внутри write(): байты — в таблицу media, в сообщении — ссылка на них.
function storeAttachment(incoming: IncomingAttachment | null): Attachment | null {
  if (!incoming) return null;
  const mediaId = saveMedia(incoming.dataUrl);
  if (!mediaId) return null;
  return {
    kind: incoming.kind,
    name: incoming.name,
    mediaId,
    ...(incoming.width && incoming.height ? { width: incoming.width, height: incoming.height } : {}),
    ...(incoming.round ? { round: true } : {}),
  };
}

function isDimension(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 20000;
}

export function isAllowedEmoji(emoji: string): boolean {
  return ALLOWED_EMOJI.has(emoji);
}

export { isOnline } from "./privacy";

export type ReactionSummary = { emoji: string; count: number; mine: boolean };

// Сводка канала для списка чатов: публичное имя, роль и можно ли писать.
export type ChannelSummary = {
  username: string | null;
  role: ChannelRole;
  canPost: boolean;
  // Права админа (у подписчика все false) и запрет пересылки — клиент по ним
  // решает, что показать в меню поста, не запрашивая «О канале».
  rights: ChannelRightsView;
  protectedContent: boolean;
};

export type ChatSummary = {
  id: string;
  kind: "dm" | "group" | "channel" | "saved" | "system";
  name: string; // username собеседника или название группы
  fullName: string | null; // «Имя Фамилия» собеседника в личном чате
  online: boolean;
  lastSeenAt: number | null;
  lastSeenHidden: boolean; // собеседник скрыл время — «был(а) недавно»
  avatar: string | null; // аватарка чата (data-URL): фото собеседника или группы
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  membersCount: number;
  muted: boolean; // уведомления этого чата выключены для текущего пользователя
  typing: string[]; // usernames тех, кто печатает прямо сейчас
  // То же с видом действия: text — печатает, voice — записывает голосовое,
  // video — снимает кружок. Старые сборки читают только typing.
  typingActivity: TypingActivity[];
  // attachment — вид вложения, чтобы клиент нарисовал иконку в превью;
  // read — для своего последнего сообщения: его уже прочитали.
  lastMessage: {
    text: string;
    timestamp: number;
    isOwn: boolean;
    read: boolean;
    attachment: Attachment["kind"] | null;
  } | null;
  unread: number;
  // Личный чат с незнакомым: он написал первым, вы ещё не отвечали
  // и общих групп у вас нет. Клиент показывает по нему памятку.
  stranger: boolean;
  memberSince: number | null; // когда собеседник зарегистрировался
  pinned: boolean; // пользователь закрепил чат вверху списка
  mentions: number; // непрочитанные сообщения группы, где вас упомянули @логином
  channel?: ChannelSummary; // только у каналов
  isBot?: boolean; // собеседник в личном чате — бот (поле есть только у ботов)
};

export type TypingActivity = { username: string; kind: TypingKind };

export type ChatMessageView = {
  id: string;
  text: string;
  timestamp: number;
  sender: string;
  senderAvatar: string | null; // аватар отправителя — в группах у каждого свой
  senderEmoji: string | null;
  senderColor: string | null;
  senderGradient: number | null;
  isOwn: boolean;
  read: boolean;
  reactions: ReactionSummary[];
  reply: { id: string; sender: string; text: string; attachment: Attachment["kind"] | null } | null;
  // Без самих данных: файл отдаётся по url и кэшируется клиентом.
  attachment: AttachmentView | null;
  edited: boolean;
  forwardedFrom: string | null; // username автора оригинала у пересланных
  transcript: string | null; // расшифровка голосового, если её уже сделали
  albumId: string | null; // общий у фото/видео, отправленных одним альбомом
  // Только у постов канала: просмотры и подпись автора (если включены подписи).
  views?: number;
  signature?: string | null;
  // Только у сообщений ботов: отправитель — бот; кнопки под сообщением.
  senderIsBot?: boolean;
  buttons?: MessageButton[][];
};

export type AttachmentView = {
  kind: Attachment["kind"];
  name: string;
  url: string;
  width?: number;
  height?: number;
  round?: boolean; // видеосообщение («кружок»)
};

function attachmentView(chatId: string, message: Message): AttachmentView | null {
  if (!message.attachment) return null;
  return {
    kind: message.attachment.kind,
    name: message.attachment.name,
    url: `/api/chats/${encodeURIComponent(chatId)}/messages/${message.id}/media`,
    ...(message.attachment.width && message.attachment.height
      ? { width: message.attachment.width, height: message.attachment.height }
      : {}),
    ...(message.attachment.round ? { round: true } : {}),
  };
}

// Начало длинного текста для превью: список чатов не тянет по 4000 символов на чат.
export function previewText(text: string): string {
  return text.length > PREVIEW_LENGTH ? `${text.slice(0, PREVIEW_LENGTH)}…` : text;
}

function dmChatId(a: string, b: string): string {
  return `dm:${[a, b].sort().join(":")}`;
}

// Имя отправителя в ленте: логин, у «Системных уведомлений» — «system».
function senderNameFrom(users: Map<string, User>): (id: string) => string {
  return (id) => (id === SYSTEM_SENDER_ID ? SYSTEM_SENDER_NAME : (users.get(id)?.username ?? "Пользователь"));
}

// Кто что делает в чате (кроме самого пользователя): для списка и шапки.
function typingOf(chatId: string, userId: string): TypingActivity[] {
  const active = typingActivityIn(chatId).filter((t) => t.userId !== userId);
  if (active.length === 0) return [];
  const users = usersByIds(active.map((t) => t.userId));
  return active
    .map((t) => ({ username: users.get(t.userId)?.username ?? null, kind: t.kind }))
    .filter((t): t is TypingActivity => t.username !== null);
}

function isAdmin(chatId: string, userId: string): boolean {
  return memberOf(chatId, userId)?.admin === true;
}

/* ---------- Служебные чаты: Kilin и «Избранное» ---------- */

// Аккаунт Kilin (бывшая «Поддержка»): обычный пользователь со служебным id,
// без пароля. Создаём лениво и приводим профиль к ASSISTANT_PROFILE.
// Внутри write().
function ensureSupportUser(): void {
  const assistant = userById(SUPPORT_USER_ID);
  if (!assistant) {
    const now = Date.now();
    stmt(`
      INSERT OR IGNORE INTO users (id, email, password_hash, salt, username, first_name, last_name, created_at,
        last_seen_at, bio, avatar, emoji, color, gradient)
      VALUES (?, 'support@kilin.local', '', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      SUPPORT_USER_ID,
      SUPPORT_USERNAME,
      ASSISTANT_PROFILE.firstName,
      ASSISTANT_PROFILE.lastName,
      now,
      now,
      ASSISTANT_PROFILE.bio,
      ASSISTANT_PROFILE.avatar,
      ASSISTANT_PROFILE.emoji,
      ASSISTANT_PROFILE.color,
      ASSISTANT_PROFILE.gradient,
    );
    return;
  }
  const differs = (Object.keys(ASSISTANT_PROFILE) as (keyof typeof ASSISTANT_PROFILE)[]).some(
    (key) => assistant[key] !== ASSISTANT_PROFILE[key],
  );
  if (differs) {
    stmt(`
      UPDATE users SET first_name = ?, last_name = ?, bio = ?, avatar = ?, emoji = ?, color = ?, gradient = ?
      WHERE id = ?`).run(
      ASSISTANT_PROFILE.firstName,
      ASSISTANT_PROFILE.lastName,
      ASSISTANT_PROFILE.bio,
      ASSISTANT_PROFILE.avatar,
      ASSISTANT_PROFILE.emoji,
      ASSISTANT_PROFILE.color,
      ASSISTANT_PROFILE.gradient,
      SUPPORT_USER_ID,
    );
  }
}

function newChat(id: string, kind: Chat["kind"], createdBy: string | null): Omit<Chat, "pinnedMessageIds"> {
  return {
    id,
    kind,
    title: null,
    avatar: null,
    emoji: null,
    color: null,
    gradient: null,
    createdBy,
    createdAt: Date.now(),
  };
}

// Личный чат с Kilin и «Избранное» у каждого (Kilin — и для бота). Внутри write().
function ensureOwnChats(userId: string, options: { includeSystem: boolean; lang?: Lang }): void {
  ensureSupportUser();
  if (userId === SUPPORT_USER_ID) return;
  const supportChat = dmChatId(userId, SUPPORT_USER_ID);
  if (!chatById(supportChat)) {
    insertChat(newChat(supportChat, "dm", null));
    addMember(supportChat, userId);
    addMember(supportChat, SUPPORT_USER_ID);
  }
  const saved = savedChatId(userId);
  if (!chatById(saved)) {
    insertChat(newChat(saved, "saved", userId));
    addMember(saved, userId);
  }
  if (options.includeSystem) ensureSystemChat(userId, options.lang);
}

// Что-то из служебных чатов ещё не заведено — тогда нужна запись.
function ownChatsMissing(userId: string, includeSystem: boolean): boolean {
  const ids = [dmChatId(userId, SUPPORT_USER_ID), savedChatId(userId)];
  if (includeSystem) ids.push(systemChatId(userId));
  const found = (stmt("SELECT COUNT(*) AS n FROM chats WHERE id IN (SELECT value FROM json_each(?))").get(idList(ids)) as {
    n: number;
  }).n;
  const support = userById(SUPPORT_USER_ID);
  const profileStale =
    !support ||
    (Object.keys(ASSISTANT_PROFILE) as (keyof typeof ASSISTANT_PROFILE)[]).some((key) => support[key] !== ASSISTANT_PROFILE[key]);
  return found < ids.length || profileStale;
}

// Чат пользователя с Kilin, даже если он ни разу не открывал список чатов
// (туда пишет Telegram-бот от имени Kilin). Возвращает id чата.
export async function ensureAssistantChat(userId: string): Promise<string> {
  if (ownChatsMissing(userId, false)) write(() => ensureOwnChats(userId, { includeSystem: false }));
  return dmChatId(userId, SUPPORT_USER_ID);
}

/* ---------- Список чатов ---------- */

type MembershipRow = {
  id: string;
  kind: string;
  title: string | null;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  muted: number;
  started: number;
  read_seq: number;
  members: number;
};

// includeSystem — клиент знает «Системные уведомления» (новые сборки iOS):
// старым сборкам этот вид чата не показываем, они приняли бы его за личку.
export async function listChats(
  userId: string,
  options: { includeSystem?: boolean; includeChannels?: boolean; lang?: Lang } = {},
): Promise<{ chats: ChatSummary[]; folders: FolderView[] }> {
  const includeSystem = options.includeSystem === true;
  // Каналы отдаём только сборкам, которые их знают: старые не разберут вид «channel».
  const includeChannels = options.includeChannels === true;
  // У каждого есть чат с Kilin и «Избранное». До карт имён: иначе при
  // первом заходе только что созданный Kilin звался бы «Пользователь».
  if (ownChatsMissing(userId, includeSystem)) write(() => ensureOwnChats(userId, { includeSystem, lang: options.lang }));
  // Наступившие отложенные сообщения уходят при любом обращении к списку.
  announceAll(deliverDue());

  return read(() => {
    const pinnedChats = prefsOf(userId).pinnedChats;
    const rows = stmt(`
      SELECT c.id, c.kind, c.title, c.avatar, c.emoji, c.color, c.gradient, m.muted, m.started, m.read_seq,
        (SELECT COUNT(*) FROM chat_members x WHERE x.chat_id = c.id) AS members
      FROM chat_members m JOIN chats c ON c.id = m.chat_id
      WHERE m.user_id = ?`).all(userId) as MembershipRow[];

    // С кем состоим в одной группе — такой собеседник уже не незнакомый.
    const groupmates = new Set(
      (
        stmt(`
          SELECT DISTINCT o.user_id FROM chat_members m
          JOIN chats c ON c.id = m.chat_id AND c.kind = 'group'
          JOIN chat_members o ON o.chat_id = m.chat_id
          WHERE m.user_id = ?`).all(userId) as { user_id: string }[]
      ).map((r) => r.user_id),
    );

    const companionIds = new Map<string, string>();
    for (const row of rows) {
      if (row.kind === "dm") {
        const other = companionOf(row.id, userId);
        if (other) companionIds.set(row.id, other);
      }
    }
    const users = usersByIds(companionIds.values());

    const supportChatId = dmChatId(userId, SUPPORT_USER_ID);
    const myUsername = userById(userId)?.username ?? null;
    const ownSavedId = savedChatId(userId);
    const ownSystemId = systemChatId(userId);
    const summaries: ChatSummary[] = [];

    const lastView = (last: Message | null, isOwn: boolean, readByOthers: boolean): ChatSummary["lastMessage"] =>
      last
        ? {
            text: previewText(last.text) || attachmentLabel(last.attachment),
            timestamp: last.timestamp,
            isOwn,
            read: readByOthers,
            attachment: last.attachment?.kind ?? null,
          }
        : null;

    for (const row of rows) {
      const kind = row.kind as ChatSummary["kind"];
      if (kind === "system" && !includeSystem) continue;
      if (kind === "channel" && !includeChannels) continue;
      const last = lastMessageOf(row.id);
      const pinned = pinnedChats.includes(row.id);
      const muted = row.muted === 1;

      if (kind === "channel") {
        const chat = chatById(row.id);
        const meta = channelMeta(row.id);
        // Заблокированный администрацией канал пропадает из списка.
        if (!chat || !meta || meta.banned) continue;
        const member = memberOf(row.id, userId);
        summaries.push({
          id: row.id,
          kind: "channel",
          name: row.title ?? "Канал",
          fullName: null,
          online: false,
          lastSeenAt: null,
          lastSeenHidden: false,
          avatar: row.avatar,
          emoji: row.emoji,
          color: row.color,
          gradient: row.gradient,
          membersCount: row.members,
          muted,
          typing: [],
          typingActivity: [],
          lastMessage: lastView(last, false, false),
          unread: unreadCount(row.id, userId, row.read_seq),
          stranger: false,
          memberSince: null,
          pinned,
          mentions: 0,
          channel: {
            username: meta.username,
            role: roleIn(chat, member) ?? "subscriber",
            canPost: (rightsBits(chat, member) & CHANNEL_RIGHT.post) !== 0,
            rights: rightsView(rightsBits(chat, member)),
            protectedContent: meta.protectedContent,
          },
        });
        continue;
      }

      if (kind === "saved") {
        summaries.push({
          id: row.id,
          kind: "saved",
          name: SAVED_TITLE,
          fullName: null,
          online: false,
          lastSeenAt: null,
          lastSeenHidden: false,
          avatar: null,
          emoji: SAVED_EMOJI,
          color: null,
          gradient: SAVED_GRADIENT,
          membersCount: 1,
          muted: false,
          typing: [],
          typingActivity: [],
          lastMessage: lastView(last, true, true),
          unread: 0,
          stranger: false,
          memberSince: null,
          pinned,
          mentions: 0,
        });
        continue;
      }

      if (kind === "system") {
        summaries.push({
          id: row.id,
          kind: "system",
          name: SYSTEM_TITLE,
          fullName: null,
          online: false,
          lastSeenAt: null,
          lastSeenHidden: false,
          avatar: null,
          emoji: SYSTEM_EMOJI,
          color: null,
          gradient: SYSTEM_GRADIENT,
          membersCount: 1,
          muted,
          typing: [],
          typingActivity: [],
          lastMessage: lastView(last, false, false),
          unread: unreadCount(row.id, userId, row.read_seq),
          stranger: false,
          memberSince: null,
          pinned,
          mentions: 0,
        });
        continue;
      }

      const isGroup = kind === "group";
      // Пустой личный чат виден только тому, кто его открыл: иначе
      // собеседник видел чат, в который ему ещё ничего не написали.
      if (!isGroup && !last && row.id !== supportChatId && row.started !== 1) continue;

      const companion = isGroup ? undefined : users.get(companionIds.get(row.id) ?? "");
      let stranger = false;
      if (!isGroup && row.id !== supportChatId && companion && !groupmates.has(companion.id)) {
        const flags = stmt(`
          SELECT EXISTS (SELECT 1 FROM messages WHERE chat_id = ? AND sender_id <> ?) AS theirs,
                 EXISTS (SELECT 1 FROM messages WHERE chat_id = ? AND sender_id = ?) AS mine`).get(
          row.id,
          userId,
          row.id,
          userId,
        ) as { theirs: number; mine: number };
        stranger = flags.theirs === 1 && flags.mine === 0;
      }

      // Печатающие: актуальные метки других участников.
      const typingActivity = typingOf(row.id, userId);
      const unread = unreadCount(row.id, userId, row.read_seq);

      const isOwnLast = last?.senderId === userId;
      summaries.push({
        id: row.id,
        kind: isGroup ? "group" : "dm",
        name: isGroup ? (row.title ?? "Группа") : (companion?.username ?? "Пользователь"),
        fullName: companion ? fullName(companion.firstName, companion.lastName) || null : null,
        // Kilin всегда «в сети»; время скрыто — по настройке собеседника.
        ...(companion ? presenceFor(userId, companion) : { online: false, lastSeenAt: null, lastSeenHidden: false }),
        avatar: isGroup ? row.avatar : (companion?.avatar ?? null),
        emoji: isGroup ? row.emoji : (companion?.emoji ?? null),
        color: isGroup ? row.color : (companion?.color ?? null),
        gradient: isGroup ? row.gradient : (companion?.gradient ?? null),
        membersCount: row.members,
        muted,
        typing: typingActivity.map((t) => t.username),
        typingActivity,
        lastMessage: lastView(last, isOwnLast, Boolean(last && isOwnLast && othersReadSeq(row.id, userId) >= last.seq)),
        unread,
        stranger,
        memberSince: companion?.createdAt ?? null,
        pinned,
        mentions: isGroup && unread > 0 ? unreadMentions(row.id, userId, myUsername, row.read_seq) : 0,
        ...(companion?.isBot ? { isBot: true } : {}),
      });
    }

    // Сверху закреплённые пользователем чаты в порядке закрепления, за ними
    // «Системные уведомления», «Избранное» и Kilin (если их не закрепили сами),
    // дальше — по свежести. Новые сборки iOS «Избранное» в списке не показывают —
    // оно в профиле, а на его месте — «Системные уведомления».
    const pinRank = (id: string) => {
      const userPin = pinnedChats.indexOf(id);
      if (userPin >= 0) return 1000 - userPin;
      return id === ownSystemId ? 3 : id === ownSavedId ? 2 : id === supportChatId ? 1 : 0;
    };
    summaries.sort((a, b) => {
      const byPin = pinRank(b.id) - pinRank(a.id);
      if (byPin !== 0) return byPin;
      return (b.lastMessage?.timestamp ?? 0) - (a.lastMessage?.timestamp ?? 0);
    });
    return { chats: summaries, folders: foldersFor(userId, new Set(rows.map((r) => r.id))) };
  });
}

/* ---------- Лента ---------- */

// Сообщения чата (последние limit, если задан) плюс кто печатает.
// Прочитанными помечает только по markRead: клиент просит об этом, когда
// чат реально на экране, а не при фоновом опросе из свёрнутого приложения.
export async function getChatMessages(
  chatId: string,
  userId: string,
  markRead: boolean,
  limit?: number,
  // preview — посмотреть публичный канал, не вступая в него (только чтение).
  // compact — без фото-аватарок отправителей (`senderAvatar: null`): каждая — до 300 КБ,
  // а лента запрашивается при каждом новом сообщении. Приложение берёт их из списка участников.
  options: { preview?: boolean; compact?: boolean } = {},
): Promise<{
  messages: ChatMessageView[];
  total: number;
  typing: string[];
  typingActivity: TypingActivity[];
  pinned: PinnedView[];
  scheduled: ScheduledView[];
} | null> {
  const member = memberChat(chatId, userId);
  const previewOnly = !member && options.preview === true && isPublicChannel(chatId);
  if (!member && !previewOnly) return null;
  announceAll(deliverDue());
  if (markRead && !previewOnly) {
    // Отметка пишется, только если действительно сдвинулась.
    const top = stmt("SELECT MAX(seq) AS seq FROM messages WHERE chat_id = ?").get(chatId) as { seq: number | null };
    const member = memberOf(chatId, userId);
    if (member && (top.seq ?? 0) > member.readSeq) write(() => markChatRead(chatId, userId));
  }

  return read(() => {
    const chat = chatById(chatId);
    if (!chat) return null;
    const total = (stmt("SELECT COUNT(*) AS n FROM messages WHERE chat_id = ?").get(chatId) as { n: number }).n;
    const rows = (
      Number.isInteger(limit) && limit! > 0
        ? (stmt("SELECT * FROM messages WHERE chat_id = ? ORDER BY seq DESC LIMIT ?").all(chatId, limit) as MessageRow[]).reverse()
        : (stmt("SELECT * FROM messages WHERE chat_id = ? ORDER BY seq").all(chatId) as MessageRow[])
    ).map(mapMessage);

    const replies = messagesByIds(rows.map((m) => m.replyTo).filter((id): id is string => id !== null));
    const pinnedMessages = messagesByIds(chat.pinnedMessageIds);
    const users = usersByIds([
      ...rows.map((m) => m.senderId),
      ...[...replies.values()].map((m) => m.senderId),
      ...[...pinnedMessages.values()].map((m) => m.senderId),
    ]);
    // Посты канала — от имени канала, а не того админа, кто их написал.
    const isChannelChat = chat.kind === "channel";
    const meta = isChannelChat ? channelMeta(chatId) : null;
    const senderName = isChannelChat ? () => chat.title ?? "Канал" : senderNameFrom(users);

    const reactions = new Map<string, { emoji: string; userId: string }[]>();
    for (const r of stmt(
      "SELECT message_id, user_id, emoji FROM reactions WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY rowid",
    ).all(idList(rows.map((m) => m.id))) as { message_id: string; user_id: string; emoji: string }[]) {
      const list = reactions.get(r.message_id) ?? [];
      list.push({ emoji: r.emoji, userId: r.user_id });
      reactions.set(r.message_id, list);
    }

    // Для своих: прочитано, если кто-то из других участников дочитал до него.
    // В «Избранном» читать некому — там всё сразу прочитано.
    const othersRead = isChannelChat ? 0 : othersReadSeq(chatId, userId);
    const messages: ChatMessageView[] = rows.map((m) => {
      const sender = users.get(m.senderId);
      const reply = m.replyTo ? replies.get(m.replyTo) : undefined;
      return {
        id: m.id,
        text: m.text,
        timestamp: m.timestamp,
        sender: senderName(m.senderId),
        senderAvatar: options.compact ? null : isChannelChat ? chat.avatar : (sender?.avatar ?? null),
        senderEmoji: isChannelChat ? chat.emoji : (sender?.emoji ?? null),
        senderColor: isChannelChat ? chat.color : (sender?.color ?? null),
        senderGradient: isChannelChat ? chat.gradient : (sender?.gradient ?? null),
        isOwn: m.senderId === userId,
        read: m.senderId === userId && chat.kind !== "saved" && !isChannelChat ? othersRead >= m.seq : true,
        reactions: summarizeReactions(reactions.get(m.id) ?? [], userId),
        reply: reply
          ? {
              id: reply.id,
              sender: senderName(reply.senderId),
              text:
                reply.text.length > REPLY_SNIPPET_LENGTH
                  ? reply.text.slice(0, REPLY_SNIPPET_LENGTH) + "…"
                  : reply.text || attachmentLabel(reply.attachment),
              attachment: reply.attachment?.kind ?? null,
            }
          : null,
        attachment: attachmentView(chatId, m),
        edited: m.edited,
        forwardedFrom: m.forwardedFrom,
        transcript: m.transcript,
        albumId: m.albumId,
        ...(isChannelChat
          ? { views: m.views, signature: meta?.signatures ? (sender?.username ?? null) : null }
          : {}),
        ...(sender?.isBot ? { senderIsBot: true } : {}),
        ...(m.buttons ? { buttons: m.buttons } : {}),
      };
    });

    const typingActivity = typingOf(chatId, userId);

    return {
      messages,
      total,
      typing: typingActivity.map((t) => t.username),
      typingActivity,
      pinned: pinnedViews(chat, senderName),
      scheduled: scheduledOf(chatId, userId).map(scheduledView),
    };
  });
}

function summarizeReactions(reactions: { emoji: string; userId: string }[], userId: string): ReactionSummary[] {
  const byEmoji = new Map<string, ReactionSummary>();
  for (const r of reactions) {
    const entry = byEmoji.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false };
    entry.count += 1;
    if (r.userId === userId) entry.mine = true;
    byEmoji.set(r.emoji, entry);
  }
  return [...byEmoji.values()];
}

// Файл вложения — только участникам чата.
export async function getMessageMedia(
  chatId: string,
  messageId: string,
  userId: string,
): Promise<{ mime: string; data: Buffer } | null> {
  // Участнику — вложение любого его чата; всем — вложения публичного канала
  // (его можно смотреть без вступления). Заблокированный канал не отдаём.
  const row = stmt(`
    SELECT md.mime, md.data FROM messages m
    LEFT JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ?
    JOIN media md ON md.id = m.media_id
    WHERE m.id = ? AND m.chat_id = ?
      AND NOT EXISTS (SELECT 1 FROM channels b WHERE b.chat_id = m.chat_id AND b.banned = 1)
      AND (cm.user_id IS NOT NULL
        OR EXISTS (SELECT 1 FROM channels p WHERE p.chat_id = m.chat_id AND p.username IS NOT NULL))`).get(userId, messageId, chatId) as { mime: string; data: Buffer } | undefined;
  return row ?? null;
}

/* ---------- Отправка и действия с сообщениями ---------- */

type SendResult =
  | {
      ok: true;
      kind: "sent";
      messageId: string;
      // Повтор уже принятого сообщения (тот же clientId): ничего не создано.
      duplicate: boolean;
      // Не первое фото альбома: push уже ушёл с первым.
      albumFollowUp: boolean;
      groupTitle: string | null;
      // Пост в канале: название канала для push (у канала нет «отправителя»).
      channelTitle: string | null;
      // Написали Kilin — пора отвечать.
      assistantChat: boolean;
      recipients: { id: string; username: string | null; muted: boolean; mentioned?: boolean }[];
    }
  | { ok: true; kind: "scheduled"; scheduledId: string; sendAt: number }
  | { ok: false; reason: string };

export async function sendMessage(
  chatId: string,
  senderId: string,
  text: string,
  replyTo?: string,
  attachment?: unknown,
  forwardedFrom?: string | null,
  options: { clientId?: string; sendAt?: number; albumId?: string; buttons?: MessageButton[][] | null } = {},
): Promise<SendResult> {
  const trimmed = text.trim();
  if (!trimmed && !attachment) return { ok: false, reason: "Пустое сообщение" };
  if (trimmed.length > maxAnyTextLength()) {
    return { ok: false, reason: `Не длиннее ${maxAnyTextLength()} символов` };
  }

  const checked = validateAttachment(attachment);
  if (!checked.ok) return checked;
  const file = checked.value;

  const clientId =
    typeof options.clientId === "string" && /^[A-Za-z0-9_.:-]{8,64}$/.test(options.clientId)
      ? options.clientId
      : undefined;

  // Альбом — только у фото и видео.
  const albumId =
    typeof options.albumId === "string" &&
    /^[A-Za-z0-9_-]{8,64}$/.test(options.albumId) &&
    (file?.kind === "image" || file?.kind === "video")
      ? options.albumId
      : undefined;

  try {
    return write(() => sendInTransaction());
  } catch (error) {
    if (error instanceof RejectedWrite) return { ok: false, reason: error.message };
    throw error;
  }

  function sendInTransaction(): SendResult {
    const chat = memberChat(chatId, senderId);
    if (!chat) return { ok: false, reason: "Чат не найден" };
    if (chat.kind === "system") {
      return { ok: false, reason: "В системные уведомления писать нельзя" };
    }
    const companion = chat.kind === "dm" ? companionOf(chatId, senderId) : null;
    // Kilin принимает тексты длиннее, чем люди; пост канала — самый длинный.
    const assistantChat = chat.kind === "dm" && senderId !== SUPPORT_USER_ID && companion === SUPPORT_USER_ID;
    const toAssistantChat = chat.kind === "dm" && (companion === SUPPORT_USER_ID || senderId === SUPPORT_USER_ID);
    const lengthLimit = chat.kind === "channel" ? MAX_CHANNEL_POST_LENGTH : MAX_MESSAGE_LENGTH;
    if (!toAssistantChat && trimmed.length > lengthLimit) {
      return { ok: false, reason: `Не длиннее ${lengthLimit} символов` };
    }

    // В канал пишут только владелец и админы с правом публикации.
    if (chat.kind === "channel") {
      const allowed = requireRight(chat, senderId, "post", "В канал пишут только админы");
      if (!allowed.ok) return allowed;
      if (postingTooFast(chatId, senderId)) return { ok: false, reason: "Слишком часто — подождите минуту" };
    }

    // Личка с заблокированным: ни туда, ни обратно.
    if (companion) {
      const blocked = blockReason(senderId, companion);
      if (blocked) return { ok: false, reason: blocked };
    }

    // Ответ-оригинал должен существовать в этом же чате; иначе просто игнорируем.
    const validReply = replyTo && messageIn(chatId, replyTo) ? replyTo : undefined;

    if (clientId) {
      const existing = stmt("SELECT id FROM messages WHERE chat_id = ? AND sender_id = ? AND client_id = ?").get(
        chatId,
        senderId,
        clientId,
      ) as { id: string } | undefined;
      if (existing) {
        return {
          ok: true,
          kind: "sent",
          messageId: existing.id,
          duplicate: true,
          albumFollowUp: false,
          groupTitle: null,
          channelTitle: null,
          assistantChat: false,
          recipients: [],
        };
      }
    }

    // Отложенное: время в будущем — сообщение ждёт своего часа отдельно.
    if (typeof options.sendAt === "number" && Number.isFinite(options.sendAt)) {
      if (options.sendAt - Date.now() >= MIN_SCHEDULE_AHEAD_MS) {
        const stored = storeAttachment(file);
        const scheduled = scheduleMessage(chat, senderId, {
          text: trimmed,
          replyTo: validReply,
          attachment: stored,
          sendAt: Math.round(options.sendAt),
          clientId,
        });
        if (!scheduled.ok) throw new RejectedWrite(scheduled.reason);
        return { ok: true, kind: "scheduled", scheduledId: scheduled.scheduled.id, sendAt: scheduled.scheduled.sendAt };
      }
    }

    const albumFollowUp =
      albumId !== undefined &&
      stmt("SELECT 1 FROM messages WHERE chat_id = ? AND sender_id = ? AND album_id = ? LIMIT 1").get(
        chatId,
        senderId,
        albumId,
      ) !== undefined;
    const message = insertMessage({
      chatId,
      senderId,
      text: trimmed,
      replyTo: validReply,
      attachment: storeAttachment(file),
      forwardedFrom: forwardedFrom ?? null,
      clientId,
      albumId,
      buttons: options.buttons ?? null,
    });
    return {
      ok: true,
      kind: "sent",
      messageId: message.id,
      duplicate: false,
      albumFollowUp,
      groupTitle: chat.kind === "group" ? (chat.title ?? "Группа") : null,
      channelTitle: chat.kind === "channel" ? (chat.title ?? "Канал") : null,
      assistantChat,
      // Остальные участники — им уходит push. muted — персональный мьют чата.
      recipients: recipientsOf(chatId, senderId, trimmed),
    };
  }
}

// Отказ посреди записи: транзакция откатывается (файл вложения не остаётся).
class RejectedWrite extends Error {}

// Редактирование своего сообщения (текст/подпись).
export async function editMessage(
  chatId: string,
  messageId: string,
  userId: string,
  text: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, reason: "Текст не может быть пустым" };

  return write(() => {
    const chat = memberChat(chatId, userId);
    if (!chat) return { ok: false as const, reason: "Чат не найден" };
    const limit =
      chat.kind === "channel"
        ? MAX_CHANNEL_POST_LENGTH
        : chat.kind === "dm" && companionOf(chatId, userId) === SUPPORT_USER_ID
          ? MAX_ASSISTANT_PROMPT_LENGTH
          : MAX_MESSAGE_LENGTH;
    if (trimmed.length > limit) {
      return { ok: false as const, reason: `Не длиннее ${limit} символов` };
    }
    const message = messageIn(chatId, messageId);
    if (!message) return { ok: false as const, reason: "Сообщение не найдено" };
    // В канале чужие посты правит админ с правом «править»; свои — тот, кто ещё может публиковать.
    const mayEdit =
      chat.kind === "channel"
        ? hasRight(chat, userId, "edit") || (message.senderId === userId && hasRight(chat, userId, "post"))
        : message.senderId === userId;
    if (!mayEdit) return { ok: false as const, reason: "Можно править только свои" };
    stmt("UPDATE messages SET text = ?, edited = 1 WHERE id = ?").run(trimmed, messageId);
    enqueueEditedForBots(messageId); // боты чата узнают о правке (edited_message)
    return { ok: true as const };
  });
}

// Удаление своего сообщения — вместе с вложением и реакциями.
export async function deleteMessage(
  chatId: string,
  messageId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  return write(() => {
    const chat = memberChat(chatId, userId);
    if (!chat) return { ok: false as const, reason: "Чат не найден" };
    const target = messageIn(chatId, messageId);
    if (!target) return { ok: false as const, reason: "Сообщение не найдено" };
    // В чате с Kilin можно убрать и его ответ, в «Системных уведомлениях» — любое.
    const ownOrAssistant =
      chat.kind === "channel"
        ? hasRight(chat, userId, "delete") || (target.senderId === userId && hasRight(chat, userId, "post"))
        : target.senderId === userId ||
          chat.kind === "system" ||
          (target.senderId === SUPPORT_USER_ID && chat.kind === "dm" && companionOf(chatId, userId) === SUPPORT_USER_ID);
    if (!ownOrAssistant) {
      return { ok: false as const, reason: "Можно удалять только свои" };
    }
    // Фото из альбома удаляется вместе со всем альбомом — сетка одна.
    const ids = target.albumId
      ? (
          stmt("SELECT id FROM messages WHERE chat_id = ? AND sender_id = ? AND album_id = ?").all(
            chatId,
            target.senderId,
            target.albumId,
          ) as { id: string }[]
        ).map((r) => r.id)
      : [target.id];
    if (!ids.includes(target.id)) ids.push(target.id);
    deleteMessages(chatId, ids);
    return { ok: true as const };
  });
}

// Переключение реакции: поставил — снял. Один человек — одна реакция одного вида.
export async function toggleReaction(
  chatId: string,
  messageId: string,
  userId: string,
  emoji: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isAllowedEmoji(emoji)) return { ok: false, reason: "Неизвестная реакция" };
  return write(() => {
    if (!memberChat(chatId, userId)) return { ok: false as const, reason: "Чат не найден" };
    if (!messageIn(chatId, messageId)) return { ok: false as const, reason: "Сообщение не найдено" };
    const removed = stmt("DELETE FROM reactions WHERE message_id = ? AND user_id = ? AND emoji = ?").run(messageId, userId, emoji);
    if (removed.changes === 0) {
      stmt("INSERT INTO reactions (message_id, user_id, emoji) VALUES (?, ?, ?)").run(messageId, userId, emoji);
    }
    return { ok: true as const };
  });
}

export async function createDm(
  userId: string,
  username: string,
): Promise<{ ok: true; chatId: string } | { ok: false; reason: string }> {
  const target = userByUsername(normalizeUsername(username));
  if (!target) return { ok: false, reason: "Пользователь не найден" };
  // Написать самому себе — это «Избранное».
  if (target.id === userId) {
    const saved = savedChatId(userId);
    if (!chatById(saved)) write(() => ensureOwnChats(userId, { includeSystem: false }));
    return { ok: true, chatId: saved };
  }

  // Чат заводим сразу (по его id идут сообщения и звонки), но собеседнику
  // он покажется только с первым сообщением — см. started в listChats.
  const chatId = dmChatId(userId, target.id);
  const member = memberOf(chatId, userId);
  if (!member || !member.started) {
    write(() => {
      if (!chatById(chatId)) {
        insertChat(newChat(chatId, "dm", userId));
        addMember(chatId, userId, { started: true });
        addMember(chatId, target.id);
      } else {
        addMember(chatId, userId);
        stmt("UPDATE chat_members SET started = 1 WHERE chat_id = ? AND user_id = ?").run(chatId, userId);
      }
    });
  }
  return { ok: true, chatId };
}

export type UserSearchResult = {
  username: string;
  fullName: string | null;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  online: boolean;
  isBot?: boolean; // бот (поле есть только у ботов)
};

const USER_SEARCH_LIMIT = 8;

type SearchUserRow = { id: string; username: string; first_name: string; last_name: string };

// Поиск людей для нового чата — по логину, имени и фамилии: сначала те,
// у кого что-то из этого начинается с запроса, потом — содержит его.
// Себя не показываем. Кириллицу SQLite в нижний регистр не переводит,
// поэтому сравнение — в JS по коротким строкам без аватаров.
export async function searchUsers(userId: string, query: string): Promise<UserSearchResult[]> {
  const q = query.trim().toLowerCase().replace(/^@/, "");
  if (q.length < 2) return [];

  const nameOf = (u: SearchUserRow) => fullName(u.first_name, u.last_name).toLocaleLowerCase("ru");
  const startsWith = (u: SearchUserRow) =>
    u.username.startsWith(q) || nameOf(u).split(" ").some((word) => word.startsWith(q));
  const matches: SearchUserRow[] = [];
  for (const u of stmt(
    "SELECT id, username, first_name, last_name FROM users WHERE username IS NOT NULL AND id <> ?",
  ).iterate(userId) as IterableIterator<SearchUserRow>) {
    if (u.username.includes(q) || nameOf(u).includes(q)) matches.push(u);
  }
  matches.sort((a, b) => {
    const aStarts = startsWith(a) ? 0 : 1;
    const bStarts = startsWith(b) ? 0 : 1;
    if (aStarts !== bStarts) return aStarts - bStarts;
    return a.username.length - b.username.length || a.username.localeCompare(b.username);
  });
  const top = matches.slice(0, USER_SEARCH_LIMIT);
  const users = usersByIds(top.map((u) => u.id));
  return top
    .map((row) => users.get(row.id))
    .filter((u): u is User & { username: string } => !!u && typeof u.username === "string")
    .map((u) => ({
      username: u.username,
      fullName: fullName(u.firstName, u.lastName) || null,
      avatar: u.avatar,
      emoji: u.emoji,
      color: u.color,
      gradient: u.gradient,
      online: presenceFor(userId, u).online,
      ...(u.isBot ? { isBot: true } : {}),
    }));
}

// ---------- Группы ----------

const MAX_GROUP_TITLE = 60;
const MAX_GROUP_MEMBERS = 50;

// skipped — кого нельзя добавить: запретили приглашать себя в группы
// (или только контактам) либо есть блокировка. Группа создаётся без них.
export async function createGroup(
  userId: string,
  title: string,
  memberNames: string[],
): Promise<{ ok: true; chatId: string; skipped: string[] } | { ok: false; reason: string }> {
  const trimmed = title.trim();
  if (!trimmed) return { ok: false, reason: "Введите название группы" };
  if (trimmed.length > MAX_GROUP_TITLE) {
    return { ok: false, reason: `Название — не длиннее ${MAX_GROUP_TITLE} символов` };
  }

  const memberIds = [userId];
  const skipped: string[] = [];
  for (const raw of memberNames) {
    const normalized = normalizeUsername(raw);
    if (!normalized) continue;
    const user = userByUsername(normalized);
    if (!user) return { ok: false, reason: `Пользователь @${normalized} не найден` };
    if (memberIds.includes(user.id)) continue;
    if (!canAddToGroup(userId, user.id)) {
      skipped.push(normalized);
      continue;
    }
    memberIds.push(user.id);
    if (memberIds.length >= MAX_GROUP_MEMBERS) break;
  }

  const chatId = `grp:${randomBytes(8).toString("hex")}`;
  write(() => {
    insertChat({
      ...newChat(chatId, "group", userId),
      title: trimmed,
      // Цвет из палитры, чтобы новая группа не выглядела серой.
      color: AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)],
    });
    for (const id of memberIds) addMember(chatId, id, { admin: id === userId });
  });
  return { ok: true, chatId, skipped };
}

// Что знает о канале его экран «О канале».
export type ChannelInfo = {
  username: string | null;
  description: string;
  signatures: boolean;
  protectedContent: boolean;
  role: ChannelRole;
  rights: ChannelRightsView;
};

export type ChatInfo = {
  id: string;
  kind: "dm" | "group" | "channel" | "saved" | "system";
  title: string;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  membersCount: number;
  muted: boolean;
  isAdmin: boolean;
  // Код ссылки-приглашения — только админам и только если ссылку уже создали.
  inviteCode: string | null;
  members: {
    id: string;
    username: string | null;
    fullName: string | null;
    avatar: string | null;
    emoji: string | null;
    color: string | null;
    gradient: number | null;
    admin: boolean;
    online: boolean;
    // Только у админов канала: роль и права.
    role?: ChannelRole;
    rights?: ChannelRightsView;
    isBot?: boolean; // участник — бот (поле есть только у ботов)
  }[];
  channel?: ChannelInfo; // только у каналов
  // Только у личного чата с ботом: чем бот полезен и какие у него команды.
  bot?: { description: string; commands: BotCommand[] };
};

export async function getChatInfo(chatId: string, userId: string): Promise<ChatInfo | null> {
  return read(() => {
    const chat = memberChat(chatId, userId);
    if (!chat) return null;
    const me = memberOf(chatId, userId);
    const muted = me?.muted === true;

    if (chat.kind === "group") {
      const members = membersOf(chatId);
      const users = usersByIds(members.map((m) => m.userId));
      return {
        id: chat.id,
        kind: "group" as const,
        title: chat.title ?? "Группа",
        avatar: chat.avatar,
        emoji: chat.emoji,
        color: chat.color,
        gradient: chat.gradient,
        membersCount: members.length,
        muted,
        isAdmin: me?.admin === true,
        inviteCode: me?.admin === true ? inviteCodeOf(chatId) : null,
        members: members.map((m) => {
          const u = users.get(m.userId);
          return {
            id: m.userId,
            username: u?.username ?? null,
            fullName: u ? fullName(u.firstName, u.lastName) || null : null,
            avatar: u?.avatar ?? null,
            emoji: u?.emoji ?? null,
            color: u?.color ?? null,
            gradient: u?.gradient ?? null,
            admin: m.admin,
            online: u ? presenceFor(userId, u).online : false,
            ...(u?.isBot ? { isBot: true } : {}),
          };
        }),
      };
    }

    if (chat.kind === "channel") {
      const meta = channelMeta(chatId);
      if (!meta) return null;
      // Подписчиков не отдаём (их тысячи, список — только админам и постранично);
      // здесь — админы: их видят все.
      const admins = membersOf(chatId).filter((m) => m.admin);
      const users = usersByIds(admins.map((m) => m.userId));
      const bits = rightsBits(chat, me);
      return {
        id: chat.id,
        kind: "channel" as const,
        title: chat.title ?? "Канал",
        avatar: chat.avatar,
        emoji: chat.emoji,
        color: chat.color,
        gradient: chat.gradient,
        membersCount: subscribersCount(chatId),
        muted,
        isAdmin: me?.admin === true,
        inviteCode: hasRight(chat, userId, "invite") ? inviteCodeOf(chatId) : null,
        members: admins.map((m) => {
          const u = users.get(m.userId);
          return {
            id: m.userId,
            username: u?.username ?? null,
            fullName: u ? fullName(u.firstName, u.lastName) || null : null,
            avatar: u?.avatar ?? null,
            emoji: u?.emoji ?? null,
            color: u?.color ?? null,
            gradient: u?.gradient ?? null,
            admin: true,
            online: u ? presenceFor(userId, u).online : false,
            role: roleIn(chat, m) ?? ("admin" as const),
            rights: rightsView(rightsBits(chat, m)),
          };
        }),
        channel: {
          username: meta.username,
          description: meta.description,
          signatures: meta.signatures,
          protectedContent: meta.protectedContent,
          role: roleIn(chat, me) ?? "subscriber",
          rights: rightsView(bits),
        },
      };
    }

    if (chat.kind === "system") {
      return {
        id: chat.id,
        kind: "system" as const,
        title: SYSTEM_TITLE,
        avatar: null,
        emoji: SYSTEM_EMOJI,
        color: null,
        gradient: SYSTEM_GRADIENT,
        membersCount: 1,
        muted,
        isAdmin: false,
        inviteCode: null,
        members: [],
      };
    }

    if (chat.kind === "saved") {
      return {
        id: chat.id,
        kind: "saved" as const,
        title: SAVED_TITLE,
        avatar: null,
        emoji: SAVED_EMOJI,
        color: null,
        gradient: SAVED_GRADIENT,
        membersCount: 1,
        muted: false,
        isAdmin: false,
        inviteCode: null,
        members: [],
      };
    }

    // Личный чат: вся «инфа» — это профиль собеседника.
    const companionId = companionOf(chatId, userId);
    const companion = companionId ? userById(companionId) : null;
    return {
      id: chat.id,
      kind: "dm" as const,
      title: companion?.username ?? "Пользователь",
      avatar: companion?.avatar ?? null,
      emoji: companion?.emoji ?? null,
      color: companion?.color ?? null,
      gradient: companion?.gradient ?? null,
      membersCount: 2,
      muted,
      isAdmin: false,
      inviteCode: null,
      members: companion
        ? [
            {
              id: companion.id,
              username: companion.username,
              fullName: fullName(companion.firstName, companion.lastName) || null,
              avatar: companion.avatar,
              emoji: companion.emoji,
              color: companion.color,
              gradient: companion.gradient,
              admin: false,
              online: presenceFor(userId, companion).online,
              ...(companion.isBot ? { isBot: true } : {}),
            },
          ]
        : [],
      ...(companion?.isBot ? { bot: botInfoOf(companion.id, companion.bio) } : {}),
    };
  });
}

// Описание и команды бота для чата с ним. BotFather — служебный бот со своим набором.
function botInfoOf(botUserId: string, fallbackBio: string): { description: string; commands: BotCommand[] } {
  if (botUserId === BOTFATHER_ID) {
    return { description: fallbackBio, commands: BOTFATHER_COMMANDS };
  }
  const bot = botByUserId(botUserId);
  return { description: bot?.description ?? "", commands: bot?.commands ?? [] };
}

function requireGroupAdmin(chatId: string, userId: string): { chat: Chat } | { error: string } {
  const chat = chatById(chatId);
  if (!chat || chat.kind !== "group") return { error: "Группа не найдена" };
  const member = memberOf(chatId, userId);
  if (!member) return { error: "Вы не участник этой группы" };
  if (!member.admin) return { error: "Только админ может это сделать" };
  return { chat };
}

// Обновление названия и аватарки группы.
export async function updateGroup(
  chatId: string,
  userId: string,
  patch: { title?: string; avatar?: string | null; emoji?: string | null; color?: string | null; gradient?: number | null },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const found = requireGroupAdmin(chatId, userId);
  if ("error" in found) return { ok: false, reason: found.error };
  const next = { ...found.chat };

  if (patch.title !== undefined) {
    const trimmed = patch.title.trim();
    if (!trimmed) return { ok: false, reason: "Название не может быть пустым" };
    if (trimmed.length > MAX_GROUP_TITLE) {
      return { ok: false, reason: `Название — не длиннее ${MAX_GROUP_TITLE} символов` };
    }
    next.title = trimmed;
  }
  if (patch.avatar !== undefined) {
    if (patch.avatar !== null && !isAvatarDataUrl(patch.avatar)) {
      return { ok: false, reason: "Файл аватарки слишком большой или не картинка" };
    }
    next.avatar = patch.avatar;
  }
  if (patch.emoji !== undefined) {
    if (patch.emoji !== null && !isAvatarEmoji(patch.emoji)) {
      return { ok: false, reason: "Такой смайлик нельзя поставить" };
    }
    next.emoji = patch.emoji;
  }
  if (patch.color !== undefined) {
    if (patch.color !== null && !isAvatarColor(patch.color)) {
      return { ok: false, reason: "Неизвестный цвет" };
    }
    next.color = patch.color;
  }
  if (patch.gradient !== undefined) {
    if (patch.gradient !== null && !isAvatarGradientIndex(patch.gradient)) {
      return { ok: false, reason: "Неизвестный градиент" };
    }
    next.gradient = patch.gradient;
  }

  write(() => {
    stmt("UPDATE chats SET title = ?, avatar = ?, emoji = ?, color = ?, gradient = ? WHERE id = ?").run(
      next.title,
      next.avatar,
      next.emoji,
      next.color,
      next.gradient,
      chatId,
    );
  });
  return { ok: true };
}

export async function addGroupMembers(
  chatId: string,
  userId: string,
  usernames: string[],
): Promise<{ ok: true; added: string[]; skipped: string[] } | { ok: false; reason: string }> {
  const found = requireGroupAdmin(chatId, userId);
  if ("error" in found) return { ok: false, reason: found.error };

  const current = new Set(memberIdsOf(chatId));
  const toAdd: { id: string; username: string }[] = [];
  const skipped: string[] = [];
  for (const raw of usernames) {
    const normalized = normalizeUsername(raw);
    if (!normalized) continue;
    const user = userByUsername(normalized);
    if (!user) return { ok: false, reason: `Пользователь @${normalized} не найден` };
    if (current.has(user.id)) continue;
    if (!canAddToGroup(userId, user.id)) {
      skipped.push(normalized);
      continue;
    }
    if (current.size >= MAX_GROUP_MEMBERS) {
      return { ok: false, reason: `В группе не больше ${MAX_GROUP_MEMBERS} участников` };
    }
    current.add(user.id);
    toAdd.push({ id: user.id, username: normalized });
  }

  // Никого не добавили, потому что все запретили приглашения, — это ошибка:
  // старые сборки приложения иначе молча ничего бы не показали.
  if (toAdd.length === 0 && skipped.length > 0) {
    return { ok: false, reason: skippedReason(skipped) };
  }
  if (toAdd.length > 0) write(() => toAdd.forEach((u) => addMember(chatId, u.id)));
  return { ok: true, added: toAdd.map((u) => u.username), skipped };
}

// Добавить людей в канал: право «приглашать»; кто запретил приглашать себя
// или в чёрном списке канала — пропускаются.
export async function addChannelMembers(
  chatId: string,
  userId: string,
  usernames: string[],
): Promise<{ ok: true; added: string[]; skipped: string[] } | { ok: false; reason: string }> {
  const chat = chatById(chatId);
  if (!chat || chat.kind !== "channel" || !memberOf(chatId, userId)) return { ok: false, reason: "Канал не найден" };
  const allowed = requireRight(chat, userId, "invite", "Добавлять людей могут только админы с таким правом");
  if (!allowed.ok) return allowed;
  if (usernames.length > 100) return { ok: false, reason: "За раз можно добавить не больше 100 человек" };

  const toAdd: { id: string; username: string }[] = [];
  const skipped: string[] = [];
  let count = subscribersCount(chatId);
  for (const raw of usernames) {
    const normalized = normalizeUsername(raw);
    if (!normalized) continue;
    const user = userByUsername(normalized);
    if (!user) return { ok: false, reason: `Пользователь @${normalized} не найден` };
    if (isMember(chatId, user.id) || toAdd.some((u) => u.id === user.id)) continue;
    if (!canAddToGroup(userId, user.id) || isBannedFromChannel(chatId, user.id)) {
      skipped.push(normalized);
      continue;
    }
    if (count >= MAX_CHANNEL_SUBSCRIBERS) {
      return { ok: false, reason: `В канале не больше ${MAX_CHANNEL_SUBSCRIBERS} подписчиков` };
    }
    count += 1;
    toAdd.push({ id: user.id, username: normalized });
  }
  if (toAdd.length === 0 && skipped.length > 0) return { ok: false, reason: skippedReason(skipped) };
  if (toAdd.length > 0) {
    write(() => {
      const seq = maxSeqOf(chatId);
      toAdd.forEach((u) => addMember(chatId, u.id, { readSeq: seq }));
    });
  }
  return { ok: true, added: toAdd.map((u) => u.username), skipped };
}

export function skippedReason(skipped: string[]): string {
  const names = skipped.map((name) => `@${name}`).join(", ");
  return skipped.length === 1
    ? `${names} не разрешает добавлять себя в группы — отправьте ссылку-приглашение`
    : `${names} не разрешают добавлять себя в группы — отправьте ссылку-приглашение`;
}

export async function removeGroupMember(
  chatId: string,
  userId: string,
  memberId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const found = requireGroupAdmin(chatId, userId);
  if ("error" in found) return { ok: false, reason: found.error };
  if (memberId === userId) return { ok: false, reason: "Себя нельзя выгнать — выйдите из группы" };
  if (!memberOf(chatId, memberId)) return { ok: false, reason: "Участник не найден" };

  write(() => removeMember(chatId, memberId));
  clearTyping(chatId, memberId);
  return { ok: true };
}

export async function setGroupAdmin(
  chatId: string,
  userId: string,
  memberId: string,
  admin: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const found = requireGroupAdmin(chatId, userId);
  if ("error" in found) return { ok: false, reason: found.error };
  if (!memberOf(chatId, memberId)) return { ok: false, reason: "Участник не найден" };
  if (!admin && memberId === userId) {
    // Единственного админа разжаловать нельзя — группой кто-то должен управлять.
    const admins = (stmt("SELECT COUNT(*) AS n FROM chat_members WHERE chat_id = ? AND admin = 1").get(chatId) as { n: number }).n;
    if (admins === 1) {
      return { ok: false, reason: "Нужен хотя бы один админ — сначала назначьте другого" };
    }
  }
  write(() => {
    stmt("UPDATE chat_members SET admin = ? WHERE chat_id = ? AND user_id = ?").run(admin ? 1 : 0, chatId, memberId);
  });
  return { ok: true };
}

export async function leaveGroup(chatId: string, userId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const chat = chatById(chatId);
  if (!chat || chat.kind !== "group" || !memberOf(chatId, userId)) {
    return { ok: false, reason: "Группа не найдена" };
  }
  write(() => {
    removeMember(chatId, userId);
    const left = memberIdsOf(chatId);
    // Совсем опустела — группа больше не нужна.
    if (left.length === 0) {
      deleteChat(chatId);
      return;
    }
    // Последний админ вышел — передаём права самому давнему участнику.
    if (!left.some((id) => isAdmin(chatId, id))) {
      stmt("UPDATE chat_members SET admin = 1 WHERE chat_id = ? AND user_id = ?").run(chatId, left[0]);
    }
  });
  clearTyping(chatId, userId);
  return { ok: true };
}

// ---------- Мьют, typing, пересылка ----------

export async function setChatMuted(
  chatId: string,
  userId: string,
  muted: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const changed = write(
    () => stmt("UPDATE chat_members SET muted = ? WHERE chat_id = ? AND user_id = ?").run(muted ? 1 : 0, chatId, userId).changes,
  );
  // Ноль изменённых строк при том же значении — тоже успех, если участник есть.
  if (changed === 0 && !memberOf(chatId, userId)) return { ok: false, reason: "Чат не найден" };
  return { ok: true };
}

const TYPING_TTL_MS = 5000;

// Отметка «печатаю»: метка живёт TYPING_TTL, клиент продлевает её, пока идёт ввод.
// Метка — в памяти процесса, база не пишется.
// kind: text — печатает, voice — записывает голосовое, video — кружок;
// null — перестал (запись отменили или отправили).
export async function setTyping(chatId: string, userId: string, kind: TypingKind | null = "text"): Promise<void> {
  if (!memberOf(chatId, userId) || isChannel(chatId)) return;
  if (kind === null) {
    markTyping(chatId, userId, 0);
    return;
  }
  markTyping(chatId, userId, Date.now() + TYPING_TTL_MS, kind);
}

// Пересылка сообщения в другой чат: копия текста и вложения (тот же файл)
// с пометкой автора.
export async function forwardMessage(
  userId: string,
  sourceChatId: string,
  messageId: string,
  targetChatId: string,
): Promise<
  | {
      ok: true;
      messageId: string;
      // Переслали в канал: push идёт от имени канала.
      channelTitle: string | null;
      recipients: { id: string; username: string | null; muted: boolean }[];
    }
  | { ok: false; reason: string }
> {
  return write(() => {
    const source = memberChat(sourceChatId, userId);
    if (!source) {
      return { ok: false as const, reason: "Чат с сообщением не найден" };
    }
    const sourceMeta = source.kind === "channel" ? channelMeta(source.id) : null;
    if (sourceMeta?.protectedContent) {
      return { ok: false as const, reason: "Автор канала запретил пересылку постов" };
    }
    const target = memberChat(targetChatId, userId);
    if (!target) return { ok: false as const, reason: "Чат для пересылки не найден" };
    if (target.kind === "system") {
      return { ok: false as const, reason: "В системные уведомления писать нельзя" };
    }
    if (target.kind === "channel") {
      const allowed = requireRight(target, userId, "post", "В канал пишут только админы");
      if (!allowed.ok) return allowed;
      if (postingTooFast(targetChatId, userId)) return { ok: false as const, reason: "Слишком часто — подождите минуту" };
    }
    // Как и обычная отправка: пересылкой в личку блокировку не обойти.
    if (target.kind === "dm") {
      const other = companionOf(targetChatId, userId);
      const blocked = other ? blockReason(userId, other) : null;
      if (blocked) return { ok: false as const, reason: blocked };
    }

    const message = messageIn(sourceChatId, messageId);
    if (!message) return { ok: false as const, reason: "Сообщение не найдено" };
    const originalAuthor =
      message.forwardedFrom ??
      (source.kind === "channel"
        ? (source.title ?? "Канал")
        : message.senderId === SYSTEM_SENDER_ID
          ? null
          : (userById(message.senderId)?.username ?? null));

    const copy = insertMessage({
      chatId: targetChatId,
      senderId: userId,
      text: message.text,
      attachment: message.attachment,
      forwardedFrom: originalAuthor,
    });
    return {
      ok: true as const,
      messageId: copy.id,
      channelTitle: target.kind === "channel" ? (target.title ?? "Канал") : null,
      recipients: recipientsOf(targetChatId, userId),
    };
  });
}

export type { Chat, Message, User };
