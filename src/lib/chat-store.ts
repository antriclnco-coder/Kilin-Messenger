import { randomBytes } from "node:crypto";
import { loadDb, markTyping, saveDb, transaction, type Attachment, type Chat, type Db, type Message, type User } from "./db";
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
} from "./system-notices";
import { MAX_ASSISTANT_PROMPT_LENGTH } from "./assistant";
import { blockReason } from "./moderation";
import { fullName } from "./phone";
import {
  announceAll,
  foldersFor,
  MIN_SCHEDULE_AHEAD_MS,
  pinnedViews,
  prefsOf,
  recipientsOf,
  scheduledView,
  scheduleMessage,
  takeDueScheduled,
  type FolderView,
  type PinnedView,
  type ScheduledView,
} from "./chat-extras";

export const MAX_MESSAGE_LENGTH = 1000;
const ONLINE_WINDOW_MS = 60_000; // «в сети», если активен за последнюю минуту
const REPLY_SNIPPET_LENGTH = 120;
const MAX_IMAGE_BYTES = 1_500_000; // лимит data-URL фото после сжатия
const MAX_VIDEO_BYTES = 6_000_000; // лимит data-URL видео
const MAX_AUDIO_BYTES = 1_500_000; // голосовое: opus/aac ~1.5 МБ хватает на пару минут

// Ограниченный набор реакций: ничего нельзя передать мимо списка.
const ALLOWED_EMOJI = new Set(["👍", "❤️", "😂", "😮", "😢", "🔥", "🎉"]);

// Проверка вложения: только image/video/audio data-URL в разумном лимите.
function validateAttachment(
  a: unknown,
): { ok: true; value: Attachment } | { ok: false; reason: string } | { ok: true; value: null } {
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

function isDimension(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 20000;
}

export function isAllowedEmoji(emoji: string): boolean {
  return ALLOWED_EMOJI.has(emoji);
}

export function isOnline(lastSeenAt: number): boolean {
  return Date.now() - lastSeenAt < ONLINE_WINDOW_MS;
}

export type ReactionSummary = { emoji: string; count: number; mine: boolean };

export type ChatSummary = {
  id: string;
  kind: "dm" | "group" | "saved" | "system";
  name: string; // username собеседника или название группы
  fullName: string | null; // «Имя Фамилия» собеседника в личном чате
  online: boolean;
  lastSeenAt: number | null;
  avatar: string | null; // аватарка чата (data-URL): фото собеседника или группы
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  membersCount: number;
  muted: boolean; // уведомления этого чата выключены для текущего пользователя
  typing: string[]; // usernames тех, кто печатает прямо сейчас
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
};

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
  // Без самих данных: файл отдаётся по url и кэшируется браузером, а опрос
  // ленты раз в 2 секунды больше не тащит мегабайты base64.
  attachment: AttachmentView | null;
  edited: boolean;
  forwardedFrom: string | null; // username автора оригинала у пересланных
  transcript: string | null; // расшифровка голосового, если её уже сделали
  albumId: string | null; // общий у фото/видео, отправленных одним альбомом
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

// Подпись вложения там, где нужен текст: превью, цитаты ответа.
// Иконку вида вложения рисует клиент по полю attachment.
function attachmentLabel(attachment: Attachment | null | undefined): string {
  if (!attachment) return "";
  if (attachment.kind === "video") return attachment.round ? "Видеосообщение" : "Видео";
  if (attachment.kind === "audio") return "Голосовое сообщение";
  return "Фото";
}

function dmChatId(a: string, b: string): string {
  return `dm:${[a, b].sort().join(":")}`;
}

function otherMembers(chat: Chat, userId: string): string[] {
  return chat.members.filter((id) => id !== userId);
}

// Аккаунт Kilin (бывшая «Поддержка»): обычный пользователь со служебным id,
// без пароля. Создаём лениво — при первом списке чатов любого пользователя,
// и сразу заводим им личный чат. Старый профиль «Поддержки» приводим к
// профилю Kilin. Возвращает true, если что-то поменяли.
function ensureSupport(db: Db, userId: string): boolean {
  let changed = false;
  let assistant = db.users.find((u) => u.id === SUPPORT_USER_ID);
  if (!assistant) {
    assistant = {
      id: SUPPORT_USER_ID,
      email: "support@kilin.local",
      passwordHash: "",
      salt: "",
      username: SUPPORT_USERNAME,
      phone: null,
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
      ...ASSISTANT_PROFILE,
    };
    db.users.push(assistant);
    changed = true;
  }
  for (const key of Object.keys(ASSISTANT_PROFILE) as (keyof typeof ASSISTANT_PROFILE)[]) {
    if (assistant[key] !== ASSISTANT_PROFILE[key]) {
      (assistant as Record<string, unknown>)[key] = ASSISTANT_PROFILE[key];
      changed = true;
    }
  }
  if (userId !== SUPPORT_USER_ID) {
    const supportChatId = dmChatId(userId, SUPPORT_USER_ID);
    if (!db.chats.some((c) => c.id === supportChatId)) {
      db.chats.push({ id: supportChatId, kind: "dm", members: [userId, SUPPORT_USER_ID] });
      changed = true;
    }
  }
  return changed;
}

// Чат пользователя с Kilin, даже если он ни разу не открывал список чатов
// (туда пишет Telegram-бот от имени Kilin). Возвращает id чата.
export const ensureAssistantChat = transaction(async function ensureAssistantChat(
  userId: string,
): Promise<string> {
  const db = await loadDb();
  if (ensureSupport(db, userId)) await saveDb(db);
  return dmChatId(userId, SUPPORT_USER_ID);
});

// «Избранное» заводим так же лениво, как чат с поддержкой.
function ensureSaved(db: Db, userId: string): boolean {
  if (userId === SUPPORT_USER_ID) return false;
  const id = savedChatId(userId);
  if (db.chats.some((c) => c.id === id)) return false;
  db.chats.push({ id, kind: "saved", members: [userId], createdAt: Date.now() });
  return true;
}

// includeSystem — клиент знает «Системные уведомления» (новые сборки iOS):
// старым сборкам этот вид чата не показываем, они приняли бы его за личку.
export const listChats = transaction(async function listChats(
  userId: string,
  options: { includeSystem?: boolean } = {},
): Promise<{ chats: ChatSummary[]; folders: FolderView[] }> {
  const includeSystem = options.includeSystem === true;
  const db = await loadDb();
  // У каждого есть закреплённый чат с Kilin. До карт имён: иначе при
  // первом заходе только что созданная поддержка звалась «Пользователь».
  const addedSupport = ensureSupport(db, userId);
  const addedSaved = ensureSaved(db, userId);
  const addedSystem = includeSystem && userId !== SUPPORT_USER_ID && ensureSystemChat(db, userId);
  // Наступившие отложенные сообщения уходят при любом обращении к списку —
  // так они доставляются и там, где нет фонового таймера (Vercel).
  const delivered = takeDueScheduled(db);
  if (addedSupport || addedSaved || addedSystem || delivered.length > 0) await saveDb(db);
  announceAll(delivered);
  const pinnedChats = prefsOf(db, userId).pinnedChats;

  const usernameById = new Map(db.users.map((u) => [u.id, u.username]));
  const userById = new Map(db.users.map((u) => [u.id, u]));

  // С кем состоим в одной группе — такой собеседник уже не незнакомый.
  const groupmates = new Set<string>();
  for (const chat of db.chats) {
    if (chat.kind === "group" && chat.members.includes(userId)) {
      for (const id of chat.members) groupmates.add(id);
    }
  }

  const supportChatId = dmChatId(userId, SUPPORT_USER_ID);
  const ownSavedId = savedChatId(userId);
  const ownSystemId = `sys:${userId}`;
  const now = Date.now();
  const summaries: ChatSummary[] = [];
  for (const chat of db.chats) {
    if (!chat.members.includes(userId)) continue;
    if (chat.kind === "system" && !includeSystem) continue;

    const chatMessages = db.messages
      .filter((m) => m.chatId === chat.id)
      .sort((a, b) => a.timestamp - b.timestamp);
    const last = chatMessages[chatMessages.length - 1] ?? null;
    const others = otherMembers(chat, userId);
    const isGroup = chat.kind === "group";
    const isSaved = chat.kind === "saved";
    const companion = isGroup || isSaved ? undefined : userById.get(others[0] ?? "");

    if (chat.kind === "system") {
      summaries.push({
        id: chat.id,
        kind: "system",
        name: SYSTEM_TITLE,
        fullName: null,
        online: false,
        lastSeenAt: null,
        avatar: null,
        emoji: SYSTEM_EMOJI,
        color: null,
        gradient: SYSTEM_GRADIENT,
        membersCount: 1,
        muted: (chat.mutedBy ?? []).includes(userId),
        typing: [],
        lastMessage: last
          ? {
              text: last.text || attachmentLabel(last.attachment),
              timestamp: last.timestamp,
              isOwn: false,
              read: false,
              attachment: last.attachment?.kind ?? null,
            }
          : null,
        unread: chatMessages.filter((m) => m.senderId !== userId && !m.readBy.includes(userId)).length,
        stranger: false,
        memberSince: null,
        pinned: pinnedChats.includes(chat.id),
      });
      continue;
    }

    if (isSaved) {
      summaries.push({
        id: chat.id,
        kind: "saved",
        name: SAVED_TITLE,
        fullName: null,
        online: false,
        lastSeenAt: null,
        avatar: null,
        emoji: SAVED_EMOJI,
        color: null,
        gradient: SAVED_GRADIENT,
        membersCount: 1,
        muted: false,
        typing: [],
        lastMessage: last
          ? {
              text: last.text || attachmentLabel(last.attachment),
              timestamp: last.timestamp,
              isOwn: true,
              read: true,
              attachment: last.attachment?.kind ?? null,
            }
          : null,
        unread: 0,
        stranger: false,
        memberSince: null,
        pinned: pinnedChats.includes(chat.id),
      });
      continue;
    }

    // Пустой личный чат виден только тому, кто его открыл: иначе
    // собеседник видел чат, в который ему ещё ничего не написали.
    if (
      !isGroup &&
      !last &&
      chat.id !== supportChatId &&
      !(chat.startedBy ?? []).includes(userId)
    ) {
      continue;
    }

    const stranger =
      !isGroup &&
      chat.id !== supportChatId &&
      !!companion &&
      !groupmates.has(companion.id) &&
      chatMessages.some((m) => m.senderId !== userId) &&
      !chatMessages.some((m) => m.senderId === userId);

    // Печатающие: актуальные метки других участников, отсекаем истёкшие.
    const typing = (chat.typing ?? [])
      .filter((t) => t.userId !== userId && t.until > now)
      .map((t) => usernameById.get(t.userId) ?? null)
      .filter((n): n is string => n !== null);

    summaries.push({
      id: chat.id,
      kind: isGroup ? "group" : "dm",
      name: isGroup ? chat.title ?? "Группа" : usernameById.get(others[0] ?? "") ?? "Пользователь",
      fullName: companion ? fullName(companion.firstName, companion.lastName) || null : null,
      // Kilin всегда «в сети».
      online: companion
        ? companion.id === SUPPORT_USER_ID ||
          now - companion.lastSeenAt < ONLINE_WINDOW_MS
        : false,
      lastSeenAt: companion?.lastSeenAt || null,
      avatar: isGroup ? chat.avatar ?? null : companion?.avatar ?? null,
      emoji: isGroup ? chat.emoji ?? null : companion?.emoji ?? null,
      color: isGroup ? chat.color ?? null : companion?.color ?? null,
      gradient: isGroup ? chat.gradient ?? null : companion?.gradient ?? null,
      membersCount: chat.members.length,
      muted: (chat.mutedBy ?? []).includes(userId),
      typing,
      lastMessage: last
        ? {
            text: last.text || attachmentLabel(last.attachment),
            timestamp: last.timestamp,
            isOwn: last.senderId === userId,
            read: last.senderId === userId && others.some((id) => last.readBy.includes(id)),
            attachment: last.attachment?.kind ?? null,
          }
        : null,
      unread: chatMessages.filter(
        (m) => m.senderId !== userId && !m.readBy.includes(userId),
      ).length,
      stranger,
      memberSince: companion?.createdAt ?? null,
      pinned: pinnedChats.includes(chat.id),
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
    const pinned = pinRank(b.id) - pinRank(a.id);
    if (pinned !== 0) return pinned;
    return (b.lastMessage?.timestamp ?? 0) - (a.lastMessage?.timestamp ?? 0);
  });
  return { chats: summaries, folders: foldersFor(db, userId) };
});

// Возвращает сообщения чата плюс кто сейчас печатает. Прочитанными помечает
// только по markRead: клиент просит об этом, когда чат реально на экране,
// а не при фоновом опросе из свёрнутой вкладки.
export const getChatMessages = transaction(async function getChatMessages(
  chatId: string,
  userId: string,
  markRead: boolean,
): Promise<{
  messages: ChatMessageView[];
  typing: string[];
  pinned: PinnedView[];
  scheduled: ScheduledView[];
} | null> {
  const db = await loadDb();
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat || !chat.members.includes(userId)) return null;
  const delivered = takeDueScheduled(db);

  const userById = new Map(db.users.map((u) => [u.id, u]));
  const usernameById = new Map(db.users.map((u) => [u.id, u.username]));
  const others = otherMembers(chat, userId);
  let changed = delivered.length > 0;

  const result = db.messages
    .filter((m) => m.chatId === chatId)
    .sort((a, b) => a.timestamp - b.timestamp)
    .map((m) => {
      if (markRead && m.senderId !== userId && !m.readBy.includes(userId)) {
        m.readBy.push(userId);
        changed = true;
      }
      const sender = userById.get(m.senderId);
      return {
        id: m.id,
        text: m.text,
        timestamp: m.timestamp,
        sender:
          m.senderId === SYSTEM_SENDER_ID
            ? SYSTEM_SENDER_NAME
            : (usernameById.get(m.senderId) ?? "Пользователь"),
        senderAvatar: sender?.avatar ?? null,
        senderEmoji: sender?.emoji ?? null,
        senderColor: sender?.color ?? null,
        senderGradient: sender?.gradient ?? null,
        isOwn: m.senderId === userId,
        // Для своих: прочитано, если кто-то из других участников отметился.
        // В «Избранном» читать некому — там всё сразу прочитано.
        read:
          m.senderId === userId && chat.kind !== "saved"
            ? others.some((id) => m.readBy.includes(id))
            : true,
        reactions: summarizeReactions(m.reactions, userId),
        reply: resolveReply(db, m.replyTo, usernameById),
        attachment: attachmentView(chatId, m),
        edited: m.edited === true,
        forwardedFrom: m.forwardedFrom ?? null,
        transcript: m.transcript ?? null,
        albumId: m.albumId ?? null,
      };
    });

  const now = Date.now();
  const typing = (chat.typing ?? [])
    .filter((t) => t.userId !== userId && t.until > now)
    .map((t) => usernameById.get(t.userId) ?? null)
    .filter((n): n is string => n !== null);

  if (changed) await saveDb(db);
  announceAll(delivered);
  const scheduled = (db.scheduled ?? [])
    .filter((m) => m.chatId === chatId && m.senderId === userId)
    .sort((a, b) => a.sendAt - b.sendAt)
    .map(scheduledView);
  return { messages: result, typing, pinned: pinnedViews(db, chat), scheduled };
});

function summarizeReactions(
  reactions: { emoji: string; userId: string }[],
  userId: string,
): ReactionSummary[] {
  const byEmoji = new Map<string, ReactionSummary>();
  for (const r of reactions) {
    const entry = byEmoji.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false };
    entry.count += 1;
    if (r.userId === userId) entry.mine = true;
    byEmoji.set(r.emoji, entry);
  }
  return [...byEmoji.values()];
}

function resolveReply(
  db: { messages: Message[]; users: User[] },
  replyTo: string | undefined,
  usernameById: Map<string, string | null>,
): ChatMessageView["reply"] {
  if (!replyTo) return null;
  const source = db.messages.find((m) => m.id === replyTo);
  if (!source) return null;
  return {
    id: source.id,
    sender: usernameById.get(source.senderId) ?? "Пользователь",
    text:
      source.text.length > REPLY_SNIPPET_LENGTH
        ? source.text.slice(0, REPLY_SNIPPET_LENGTH) + "…"
        : source.text || attachmentLabel(source.attachment),
    attachment: source.attachment?.kind ?? null,
  };
}

// Вложение сообщения для отдачи файлом — только участникам чата.
export async function getMessageMedia(
  chatId: string,
  messageId: string,
  userId: string,
): Promise<Attachment | null> {
  const db = await loadDb();
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat || !chat.members.includes(userId)) return null;
  const message = db.messages.find((m) => m.id === messageId && m.chatId === chatId);
  return message?.attachment ?? null;
}

export const sendMessage = transaction(async function sendMessage(
  chatId: string,
  senderId: string,
  text: string,
  replyTo?: string,
  attachment?: unknown,
  forwardedFrom?: string | null,
  options: { clientId?: string; sendAt?: number; albumId?: string } = {},
): Promise<
  | {
      ok: true;
      kind: "sent";
      messageId: string;
      // Повтор уже принятого сообщения (тот же clientId): ничего не создано.
      duplicate: boolean;
      // Не первое фото альбома: push уже ушёл с первым.
      albumFollowUp: boolean;
      groupTitle: string | null;
      // Написали Kilin — пора отвечать.
      assistantChat: boolean;
      recipients: { id: string; username: string | null; muted: boolean }[];
    }
  | { ok: true; kind: "scheduled"; scheduledId: string; sendAt: number }
  | { ok: false; reason: string }
> {
  const trimmed = text.trim();
  if (!trimmed && !attachment) return { ok: false, reason: "Пустое сообщение" };
  if (trimmed.length > MAX_ASSISTANT_PROMPT_LENGTH) {
    return { ok: false, reason: `Не длиннее ${MAX_ASSISTANT_PROMPT_LENGTH} символов` };
  }

  const checked = validateAttachment(attachment);
  if (!checked.ok) return checked;
  const file = checked.value;

  const db = await loadDb();
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat || !chat.members.includes(senderId)) {
    return { ok: false, reason: "Чат не найден" };
  }
  if (chat.kind === "system") {
    return { ok: false, reason: "В системные уведомления писать нельзя" };
  }
  // Длинные тексты — только для Kilin: людям лимит прежний.
  const assistantChat = chat.kind === "dm" && chat.members.includes(SUPPORT_USER_ID) && senderId !== SUPPORT_USER_ID;
  if (!assistantChat && trimmed.length > MAX_MESSAGE_LENGTH) {
    return { ok: false, reason: `Не длиннее ${MAX_MESSAGE_LENGTH} символов` };
  }

  // Личка с заблокированным: ни туда, ни обратно.
  if (chat.kind === "dm") {
    const other = chat.members.find((id) => id !== senderId);
    const blocked = other ? blockReason(db, senderId, other) : null;
    if (blocked) return { ok: false, reason: blocked };
  }

  // Ответ-оригинал должен существовать в этом же чате; иначе просто игнорируем.
  const validReply =
    replyTo && db.messages.some((m) => m.id === replyTo && m.chatId === chatId)
      ? replyTo
      : undefined;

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

  // Отложенное: время в будущем — сообщение ждёт своего часа отдельно.
  if (typeof options.sendAt === "number" && Number.isFinite(options.sendAt)) {
    if (options.sendAt - Date.now() >= MIN_SCHEDULE_AHEAD_MS) {
      const scheduled = scheduleMessage(db, chat, senderId, {
        text: trimmed,
        replyTo: validReply,
        attachment: file,
        sendAt: Math.round(options.sendAt),
        clientId,
      });
      if (!scheduled.ok) return scheduled;
      await saveDb(db);
      return { ok: true, kind: "scheduled", scheduledId: scheduled.scheduled.id, sendAt: scheduled.scheduled.sendAt };
    }
  }

  if (clientId) {
    const existing = db.messages.find(
      (m) => m.chatId === chatId && m.senderId === senderId && m.clientId === clientId,
    );
    if (existing) {
      return {
        ok: true,
        kind: "sent",
        messageId: existing.id,
        duplicate: true,
        albumFollowUp: false,
        groupTitle: null,
        assistantChat: false,
        recipients: [],
      };
    }
  }

  const albumFollowUp =
    albumId !== undefined &&
    db.messages.some((m) => m.chatId === chatId && m.senderId === senderId && m.albumId === albumId);
  const messageId = randomBytes(10).toString("hex");
  db.messages.push({
    id: messageId,
    chatId,
    senderId,
    text: trimmed,
    timestamp: Date.now(),
    readBy: [],
    reactions: [],
    replyTo: validReply,
    attachment: file,
    forwardedFrom: forwardedFrom ?? null,
    clientId,
    albumId,
  });
  await saveDb(db);
  return {
    ok: true,
    kind: "sent",
    messageId,
    duplicate: false,
    albumFollowUp,
    groupTitle: chat.kind === "group" ? (chat.title ?? "Группа") : null,
    assistantChat,
    // Остальные участники — им уходим в push. muted — персональный мьют чата.
    recipients: recipientsOf(db, chat, senderId),
  };
});

// Редактирование своего сообщения (текст/подпись).
export const editMessage = transaction(async function editMessage(
  chatId: string,
  messageId: string,
  userId: string,
  text: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, reason: "Текст не может быть пустым" };

  const db = await loadDb();
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat || !chat.members.includes(userId)) {
    return { ok: false, reason: "Чат не найден" };
  }
  const limit = chat.kind === "dm" && chat.members.includes(SUPPORT_USER_ID) ? MAX_ASSISTANT_PROMPT_LENGTH : MAX_MESSAGE_LENGTH;
  if (trimmed.length > limit) {
    return { ok: false, reason: `Не длиннее ${limit} символов` };
  }
  const message = db.messages.find((m) => m.id === messageId && m.chatId === chatId);
  if (!message) return { ok: false, reason: "Сообщение не найдено" };
  if (message.senderId !== userId) return { ok: false, reason: "Можно править только свои" };

  message.text = trimmed;
  message.edited = true;
  await saveDb(db);
  return { ok: true };
});

// Удаление своего сообщения — вместе с вложением и реакциями.
export const deleteMessage = transaction(async function deleteMessage(
  chatId: string,
  messageId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const db = await loadDb();
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat || !chat.members.includes(userId)) {
    return { ok: false, reason: "Чат не найден" };
  }
  const index = db.messages.findIndex((m) => m.id === messageId && m.chatId === chatId);
  if (index < 0) return { ok: false, reason: "Сообщение не найдено" };
  const target = db.messages[index];
  // В чате с Kilin можно убрать и его ответ, в «Системных уведомлениях» — любое.
  const ownOrAssistant =
    target.senderId === userId ||
    chat.kind === "system" ||
    (target.senderId === SUPPORT_USER_ID && chat.kind === "dm" && chat.members.includes(SUPPORT_USER_ID));
  if (!ownOrAssistant) {
    return { ok: false, reason: "Можно удалять только свои" };
  }

  // Фото из альбома удаляется вместе со всем альбомом — сетка одна.
  const removed = new Set(
    db.messages
      .filter(
        (m) =>
          m.id === messageId ||
          (target.albumId !== undefined &&
            m.chatId === chatId &&
            m.senderId === target.senderId &&
            m.albumId === target.albumId),
      )
      .map((m) => m.id),
  );

  // Чистим ответ-цитаты и закрепы, указывающие на удалённые сообщения.
  db.messages = db.messages.filter((m) => !removed.has(m.id));
  for (const m of db.messages) {
    if (m.replyTo && removed.has(m.replyTo)) m.replyTo = undefined;
  }
  chat.pinnedMessageIds = (chat.pinnedMessageIds ?? []).filter((id) => !removed.has(id));
  await saveDb(db);
  return { ok: true };
});

// Переключение реакции: поставил — снял. Один человек — одна реакция одного вида.
export const toggleReaction = transaction(async function toggleReaction(
  chatId: string,
  messageId: string,
  userId: string,
  emoji: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!isAllowedEmoji(emoji)) return { ok: false, reason: "Неизвестная реакция" };

  const db = await loadDb();
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat || !chat.members.includes(userId)) {
    return { ok: false, reason: "Чат не найден" };
  }

  const message = db.messages.find((m) => m.id === messageId && m.chatId === chatId);
  if (!message) return { ok: false, reason: "Сообщение не найдено" };

  const existing = message.reactions.findIndex(
    (r) => r.userId === userId && r.emoji === emoji,
  );
  if (existing >= 0) {
    message.reactions.splice(existing, 1);
  } else {
    message.reactions.push({ emoji, userId });
  }
  await saveDb(db);
  return { ok: true };
});

export const createDm = transaction(async function createDm(
  userId: string,
  username: string,
): Promise<{ ok: true; chatId: string } | { ok: false; reason: string }> {
  const normalized = username.trim().toLowerCase().replace(/^@/, "");

  const db = await loadDb();
  const target = db.users.find((u) => u.username === normalized);
  if (!target) return { ok: false, reason: "Пользователь не найден" };
  // Написать самому себе — это «Избранное».
  if (target.id === userId) {
    if (ensureSaved(db, userId)) await saveDb(db);
    return { ok: true, chatId: savedChatId(userId) };
  }

  // Чат заводим сразу (по его id идут сообщения и звонки), но собеседнику
  // он покажется только с первым сообщением — см. startedBy в listChats.
  const chatId = dmChatId(userId, target.id);
  const existing = db.chats.find((c) => c.id === chatId);
  if (!existing) {
    db.chats.push({
      id: chatId,
      kind: "dm",
      members: [userId, target.id],
      createdBy: userId,
      createdAt: Date.now(),
      startedBy: [userId],
    });
    await saveDb(db);
  } else if (!(existing.startedBy ?? []).includes(userId)) {
    existing.startedBy = [...(existing.startedBy ?? []), userId];
    await saveDb(db);
  }
  return { ok: true, chatId };
});

export type UserSearchResult = {
  username: string;
  fullName: string | null;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  online: boolean;
};

const USER_SEARCH_LIMIT = 8;

// Поиск людей для нового чата — по логину, имени и фамилии: сначала те,
// у кого что-то из этого начинается с запроса, потом — содержит его.
// Себя не показываем.
export async function searchUsers(userId: string, query: string): Promise<UserSearchResult[]> {
  const q = query.trim().toLowerCase().replace(/^@/, "");
  if (q.length < 2) return [];

  const db = await loadDb();
  const nameOf = (u: User) => fullName(u.firstName, u.lastName).toLocaleLowerCase("ru");
  const startsWith = (u: User & { username: string }) =>
    u.username.startsWith(q) || nameOf(u).split(" ").some((word) => word.startsWith(q));
  const matches = db.users.filter(
    (u): u is User & { username: string } =>
      u.id !== userId &&
      typeof u.username === "string" &&
      (u.username.includes(q) || nameOf(u).includes(q)),
  );
  matches.sort((a, b) => {
    const aStarts = startsWith(a) ? 0 : 1;
    const bStarts = startsWith(b) ? 0 : 1;
    if (aStarts !== bStarts) return aStarts - bStarts;
    return a.username.length - b.username.length || a.username.localeCompare(b.username);
  });
  return matches.slice(0, USER_SEARCH_LIMIT).map((u) => ({
    username: u.username,
    fullName: fullName(u.firstName, u.lastName) || null,
    avatar: u.avatar,
    emoji: u.emoji,
    color: u.color,
    gradient: u.gradient,
    online: u.id === SUPPORT_USER_ID || isOnline(u.lastSeenAt),
  }));
}

// ---------- Группы ----------

const MAX_GROUP_TITLE = 60;
const MAX_GROUP_MEMBERS = 50;

export const createGroup = transaction(async function createGroup(
  userId: string,
  title: string,
  memberNames: string[],
): Promise<{ ok: true; chatId: string } | { ok: false; reason: string }> {
  const trimmed = title.trim();
  if (!trimmed) return { ok: false, reason: "Введите название группы" };
  if (trimmed.length > MAX_GROUP_TITLE) {
    return { ok: false, reason: `Название — не длиннее ${MAX_GROUP_TITLE} символов` };
  }

  const db = await loadDb();
  const byUsername = new Map(db.users.map((u) => [u.username, u]));
  const memberIds = new Set<string>([userId]);
  for (const raw of memberNames) {
    const normalized = raw.trim().toLowerCase().replace(/^@/, "");
    if (!normalized) continue;
    const user = byUsername.get(normalized);
    if (!user) return { ok: false, reason: `Пользователь @${normalized} не найден` };
    memberIds.add(user.id);
    if (memberIds.size >= MAX_GROUP_MEMBERS) break;
  }

  const chat: Chat = {
    id: `grp:${randomBytes(8).toString("hex")}`,
    kind: "group",
    members: [...memberIds],
    title: trimmed,
    avatar: null,
    emoji: null,
    // Дефолтный цвет из палитры, чтобы новая группа не выглядела серой.
    color: AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)],
    gradient: null,
    adminIds: [userId],
    createdBy: userId,
    createdAt: Date.now(),
    mutedBy: [],
    typing: [],
  };
  db.chats.push(chat);
  await saveDb(db);
  return { ok: true, chatId: chat.id };
});

export type ChatInfo = {
  id: string;
  kind: "dm" | "group" | "saved" | "system";
  title: string;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  membersCount: number;
  muted: boolean;
  isAdmin: boolean;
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
  }[];
};

export async function getChatInfo(
  chatId: string,
  userId: string,
): Promise<ChatInfo | null> {
  const db = await loadDb();
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat || !chat.members.includes(userId)) return null;

  const isGroup = chat.kind === "group";
  const userById = new Map(db.users.map((u) => [u.id, u]));
  const adminIds = new Set(chat.adminIds ?? []);
  const others = otherMembers(chat, userId);

  if (isGroup) {
    return {
      id: chat.id,
      kind: "group",
      title: chat.title ?? "Группа",
      avatar: chat.avatar ?? null,
      emoji: chat.emoji ?? null,
      color: chat.color ?? null,
      gradient: chat.gradient ?? null,
      membersCount: chat.members.length,
      muted: (chat.mutedBy ?? []).includes(userId),
      isAdmin: adminIds.has(userId),
      members: chat.members.map((memberId) => {
        const u = userById.get(memberId);
        return {
          id: memberId,
          username: u?.username ?? null,
          fullName: u ? fullName(u.firstName, u.lastName) || null : null,
          avatar: u?.avatar ?? null,
          emoji: u?.emoji ?? null,
          color: u?.color ?? null,
          gradient: u?.gradient ?? null,
          admin: adminIds.has(memberId),
          online: memberId === SUPPORT_USER_ID || isOnline(u?.lastSeenAt ?? 0),
        };
      }),
    };
  }

  if (chat.kind === "system") {
    return {
      id: chat.id,
      kind: "system",
      title: SYSTEM_TITLE,
      avatar: null,
      emoji: SYSTEM_EMOJI,
      color: null,
      gradient: SYSTEM_GRADIENT,
      membersCount: 1,
      muted: (chat.mutedBy ?? []).includes(userId),
      isAdmin: false,
      members: [],
    };
  }

  if (chat.kind === "saved") {
    return {
      id: chat.id,
      kind: "saved",
      title: SAVED_TITLE,
      avatar: null,
      emoji: SAVED_EMOJI,
      color: null,
      gradient: SAVED_GRADIENT,
      membersCount: 1,
      muted: false,
      isAdmin: false,
      members: [],
    };
  }

  // Личный чат: вся «инфа» — это профиль собеседника.
  const companion = userById.get(others[0] ?? "");
  return {
    id: chat.id,
    kind: "dm",
    title: companion?.username ?? "Пользователь",
    avatar: companion?.avatar ?? null,
    emoji: companion?.emoji ?? null,
    color: companion?.color ?? null,
    gradient: companion?.gradient ?? null,
    membersCount: 2,
    muted: (chat.mutedBy ?? []).includes(userId),
    isAdmin: false,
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
            online: companion.id === SUPPORT_USER_ID || isOnline(companion.lastSeenAt),
          },
        ]
      : [],
  };
}

function requireGroupAdmin(db: Db, chatId: string, userId: string):
  | { chat: Chat }
  | { error: string } {
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat || chat.kind !== "group") return { error: "Группа не найдена" };
  if (!chat.members.includes(userId)) return { error: "Вы не участник этой группы" };
  if (!(chat.adminIds ?? []).includes(userId)) return { error: "Только админ может это сделать" };
  return { chat };
}

// Обновление названия и аватарки группы.
export const updateGroup = transaction(async function updateGroup(
  chatId: string,
  userId: string,
  patch: { title?: string; avatar?: string | null; emoji?: string | null; color?: string | null; gradient?: number | null },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const db = await loadDb();
  const found = requireGroupAdmin(db, chatId, userId);
  if ("error" in found) return { ok: false, reason: found.error };
  const chat = found.chat;

  if (patch.title !== undefined) {
    const trimmed = patch.title.trim();
    if (!trimmed) return { ok: false, reason: "Название не может быть пустым" };
    if (trimmed.length > MAX_GROUP_TITLE) {
      return { ok: false, reason: `Название — не длиннее ${MAX_GROUP_TITLE} символов` };
    }
    chat.title = trimmed;
  }
  if (patch.avatar !== undefined) {
    if (patch.avatar !== null && !isAvatarDataUrl(patch.avatar)) {
      return { ok: false, reason: "Файл аватарки слишком большой или не картинка" };
    }
    chat.avatar = patch.avatar;
  }
  if (patch.emoji !== undefined) {
    if (patch.emoji !== null && !isAvatarEmoji(patch.emoji)) {
      return { ok: false, reason: "Такой смайлик нельзя поставить" };
    }
    chat.emoji = patch.emoji;
  }
  if (patch.color !== undefined) {
    if (patch.color !== null && !isAvatarColor(patch.color)) {
      return { ok: false, reason: "Неизвестный цвет" };
    }
    chat.color = patch.color;
  }
  if (patch.gradient !== undefined) {
    if (patch.gradient !== null && !isAvatarGradientIndex(patch.gradient)) {
      return { ok: false, reason: "Неизвестный градиент" };
    }
    chat.gradient = patch.gradient;
  }

  await saveDb(db);
  return { ok: true };
});

export const addGroupMembers = transaction(async function addGroupMembers(
  chatId: string,
  userId: string,
  usernames: string[],
): Promise<{ ok: true; added: string[] } | { ok: false; reason: string }> {
  const db = await loadDb();
  const found = requireGroupAdmin(db, chatId, userId);
  if ("error" in found) return { ok: false, reason: found.error };
  const chat = found.chat;

  const byUsername = new Map(db.users.map((u) => [u.username, u]));
  const added: string[] = [];
  for (const raw of usernames) {
    const normalized = raw.trim().toLowerCase().replace(/^@/, "");
    if (!normalized) continue;
    const user = byUsername.get(normalized);
    if (!user) return { ok: false, reason: `Пользователь @${normalized} не найден` };
    if (!chat.members.includes(user.id)) {
      if (chat.members.length >= MAX_GROUP_MEMBERS) {
        return { ok: false, reason: `В группе не больше ${MAX_GROUP_MEMBERS} участников` };
      }
      chat.members.push(user.id);
      added.push(normalized);
    }
  }

  if (added.length > 0) await saveDb(db);
  return { ok: true, added };
});

export const removeGroupMember = transaction(async function removeGroupMember(
  chatId: string,
  userId: string,
  memberId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const db = await loadDb();
  const found = requireGroupAdmin(db, chatId, userId);
  if ("error" in found) return { ok: false, reason: found.error };
  const chat = found.chat;

  if (memberId === userId) return { ok: false, reason: "Себя нельзя выгнать — выйдите из группы" };
  if (!chat.members.includes(memberId)) return { ok: false, reason: "Участник не найден" };

  chat.members = chat.members.filter((id) => id !== memberId);
  chat.adminIds = (chat.adminIds ?? []).filter((id) => id !== memberId);
  chat.typing = (chat.typing ?? []).filter((t) => t.userId !== memberId);
  await saveDb(db);
  return { ok: true };
});

export const setGroupAdmin = transaction(async function setGroupAdmin(
  chatId: string,
  userId: string,
  memberId: string,
  admin: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const db = await loadDb();
  const found = requireGroupAdmin(db, chatId, userId);
  if ("error" in found) return { ok: false, reason: found.error };
  const chat = found.chat;

  if (!chat.members.includes(memberId)) return { ok: false, reason: "Участник не найден" };
  const adminIds = new Set(chat.adminIds ?? []);
  if (admin) {
    adminIds.add(memberId);
  } else {
    // Единственного админа разжаловать нельзя — группой кто-то должен управлять.
    if (memberId === userId && adminIds.size === 1) {
      return { ok: false, reason: "Нужен хотя бы один админ — сначала назначьте другого" };
    }
    adminIds.delete(memberId);
  }
  chat.adminIds = [...adminIds];
  await saveDb(db);
  return { ok: true };
});

export const leaveGroup = transaction(async function leaveGroup(
  chatId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const db = await loadDb();
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat || chat.kind !== "group" || !chat.members.includes(userId)) {
    return { ok: false, reason: "Группа не найдена" };
  }

  chat.members = chat.members.filter((id) => id !== userId);
  chat.adminIds = (chat.adminIds ?? []).filter((id) => id !== userId);
  chat.typing = (chat.typing ?? []).filter((t) => t.userId !== userId);

  // Последний админ вышел — передаём права первому оставшемуся.
  if (chat.members.length > 0 && (chat.adminIds ?? []).length === 0) {
    chat.adminIds = [chat.members[0]];
  }
  // Совсем опустела — группа больше не нужна.
  if (chat.members.length === 0) {
    db.chats = db.chats.filter((c) => c.id !== chatId);
    db.messages = db.messages.filter((m) => m.chatId !== chatId);
  }
  await saveDb(db);
  return { ok: true };
});

// ---------- Мьют, typing, пересылка ----------

export const setChatMuted = transaction(async function setChatMuted(
  chatId: string,
  userId: string,
  muted: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const db = await loadDb();
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat || !chat.members.includes(userId)) {
    return { ok: false, reason: "Чат не найден" };
  }
  const set = new Set(chat.mutedBy ?? []);
  if (muted) set.add(userId);
  else set.delete(userId);
  chat.mutedBy = [...set];
  await saveDb(db);
  return { ok: true };
});

const TYPING_TTL_MS = 5000;

// Отметка «печатаю»: метка живёт TYPING_TTL, клиент продлевает её, пока идёт ввод.
// Метка пишется мимо базы (markTyping), JSON не переписывается.
export async function setTyping(chatId: string, userId: string): Promise<void> {
  const db = await loadDb();
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat || !chat.members.includes(userId)) return;
  await markTyping(chatId, userId, Date.now() + TYPING_TTL_MS);
}

// Пересылка сообщения в другой чат: копия текста/вложения с пометкой автора.
export const forwardMessage = transaction(async function forwardMessage(
  userId: string,
  sourceChatId: string,
  messageId: string,
  targetChatId: string,
): Promise<
  | { ok: true; recipients: { id: string; username: string | null; muted: boolean }[] }
  | { ok: false; reason: string }
> {
  const db = await loadDb();
  const source = db.chats.find((c) => c.id === sourceChatId);
  const target = db.chats.find((c) => c.id === targetChatId);
  if (!source || !source.members.includes(userId)) {
    return { ok: false, reason: "Чат с сообщением не найден" };
  }
  if (!target || !target.members.includes(userId)) {
    return { ok: false, reason: "Чат для пересылки не найден" };
  }
  if (target.kind === "system") {
    return { ok: false, reason: "В системные уведомления писать нельзя" };
  }
  // Как и обычная отправка: пересылкой в личку блокировку не обойти.
  if (target.kind === "dm") {
    const other = target.members.find((id) => id !== userId);
    const blocked = other ? blockReason(db, userId, other) : null;
    if (blocked) return { ok: false, reason: blocked };
  }

  const message = db.messages.find((m) => m.id === messageId && m.chatId === sourceChatId);
  if (!message) return { ok: false, reason: "Сообщение не найдено" };

  const usernameById = new Map(db.users.map((u) => [u.id, u.username]));
  const originalAuthor =
    message.forwardedFrom ?? usernameById.get(message.senderId) ?? null;

  db.messages.push({
    id: randomBytes(10).toString("hex"),
    chatId: targetChatId,
    senderId: userId,
    text: message.text,
    timestamp: Date.now(),
    readBy: [],
    reactions: [],
    attachment: message.attachment ?? null,
    forwardedFrom: originalAuthor,
  });
  await saveDb(db);
  return {
    ok: true,
    recipients: target.members
      .filter((memberId) => memberId !== userId)
      .map((memberId) => ({
        id: memberId,
        username: db.users.find((u) => u.id === memberId)?.username ?? null,
        muted: (target.mutedBy ?? []).includes(memberId),
      })),
  };
});

export type { Chat, Message, User };
