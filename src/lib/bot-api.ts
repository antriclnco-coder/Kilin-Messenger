import { announceMessage } from "./announce";
import { deleteMessage, getChatInfo, leaveGroup, MAX_MESSAGE_LENGTH, sendMessage, setTyping } from "./chat-store";
import { MAX_CHANNEL_POST_LENGTH } from "./channels";
import { stmt, write, type MessageButton, type User } from "./db";
import { blockReason } from "./moderation";
import { hitRateLimit } from "./rate-limit";
import { memberChat, memberOf, messageIn, usersByIds } from "./rows";
import {
  answerCallback,
  chatObject,
  enqueueCallback,
  messageObjectById,
  pendingUpdateCount,
  takeUpdates,
  userObject,
  waitForCallbackAnswer,
  waitForUpdates,
  BOTFATHER_ID,
  type CallbackAnswer,
} from "./bot-updates";
import {
  checkBotName,
  checkCommands,
  botByUserId,
  setBotCommands,
  setBotDescription,
  setBotName,
  setWebhookRecord,
  type BotRecord,
} from "./bots";
import { resetWebhookBackoff } from "./bot-webhook";
import { checkPublicUrl, fetchPublic } from "./web-tools";

/*
  Методы Bot API: POST/GET /bot/<токен>/<метод>. Каждый метод — функция
  (params, контекст) → result либо BotApiError. Маршрут (src/app/bot) разбирает
  токен и тело, здесь — логика. Список методов и примеры — docs/bots.md.
*/

export class BotApiError extends Error {
  constructor(
    public code: number,
    message: string,
    public parameters?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export type BotContext = { bot: BotRecord; user: User; signal?: AbortSignal };
export type Params = Record<string, unknown>;

/* ---------- Разбор параметров ---------- */

function str(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return undefined;
}

function requiredStr(params: Params, name: string): string {
  const value = str(params[name]);
  if (value === undefined || value === "") throw new BotApiError(400, `Не указан параметр ${name}`);
  return value;
}

function optionalInt(params: Params, name: string): number | undefined {
  const value = params[name];
  if (value === undefined || value === null || value === "") return undefined;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(n)) throw new BotApiError(400, `Параметр ${name} — целое число`);
  return n;
}

function flag(value: unknown): boolean {
  return value === true || value === "true" || value === "1" || value === 1;
}

// Через query и form значения — строки: вложенные объекты приходят JSON-текстом.
function json(value: unknown, name: string): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    throw new BotApiError(400, `Параметр ${name} — некорректный JSON`);
  }
}

// «@имя» публичного канала → id чата, иначе id как есть.
function chatIdOf(params: Params, name = "chat_id"): string {
  const raw = requiredStr(params, name).trim();
  if (raw.startsWith("@")) {
    const row = stmt("SELECT chat_id FROM channels WHERE username = ?").get(raw.slice(1).toLowerCase()) as { chat_id: string } | undefined;
    if (!row) throw new BotApiError(400, "Чат не найден");
    return row.chat_id;
  }
  return raw;
}

/* ---------- Кнопки ---------- */

const MAX_BUTTON_ROWS = 8;
const MAX_BUTTONS_PER_ROW = 8;
const MAX_BUTTONS = 50;

// reply_markup {inline_keyboard: [[{text, callback_data | url}]]} → кнопки для базы.
// null — параметра нет (кнопки не трогаем), [] — убрать кнопки.
export function parseReplyMarkup(raw: unknown): MessageButton[][] | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const markup = json(raw, "reply_markup") as { inline_keyboard?: unknown } | null;
  const keyboard = markup?.inline_keyboard;
  if (!Array.isArray(keyboard)) throw new BotApiError(400, "reply_markup: нужен объект {inline_keyboard: [[…]]}");
  if (keyboard.length > MAX_BUTTON_ROWS) throw new BotApiError(400, `Строк кнопок — не больше ${MAX_BUTTON_ROWS}`);
  let total = 0;
  const rows: MessageButton[][] = [];
  for (const row of keyboard) {
    if (!Array.isArray(row)) throw new BotApiError(400, "inline_keyboard — массив массивов кнопок");
    if (row.length > MAX_BUTTONS_PER_ROW) throw new BotApiError(400, `В строке — не больше ${MAX_BUTTONS_PER_ROW} кнопок`);
    const buttons: MessageButton[] = [];
    for (const item of row) {
      const text = typeof item?.text === "string" ? item.text.trim() : "";
      if (!text || [...text].length > 64) throw new BotApiError(400, "Текст кнопки — от 1 до 64 символов");
      const data = item.callback_data;
      const url = item.url;
      if ((data === undefined) === (url === undefined)) {
        throw new BotApiError(400, "У кнопки должно быть ровно одно из полей: callback_data или url");
      }
      if (data !== undefined) {
        if (typeof data !== "string" || !data || Buffer.byteLength(data) > 64) {
          throw new BotApiError(400, "callback_data — строка до 64 байт");
        }
        buttons.push({ text, data });
      } else {
        if (typeof url !== "string" || url.length > 512 || !/^https?:\/\/[^\s]+$/i.test(url)) {
          throw new BotApiError(400, "url кнопки — ссылка http:// или https://");
        }
        buttons.push({ text, url });
      }
      total += 1;
    }
    if (buttons.length > 0) rows.push(buttons);
  }
  if (total > MAX_BUTTONS) throw new BotApiError(400, `Кнопок — не больше ${MAX_BUTTONS}`);
  return rows;
}

/* ---------- Отправка от имени бота ---------- */

const MIME_BY_KIND = { image: "image/", video: "video/", audio: "audio/" } as const;
type MediaKind = keyof typeof MIME_BY_KIND;

// Файл из параметра: data-URL, base64 (тогда mime — по типу отправки) или ссылка на публичный файл.
async function resolveMedia(value: unknown, kind: MediaKind): Promise<string> {
  if (typeof value !== "string" || !value) throw new BotApiError(400, "Файл не указан");
  if (value.startsWith("data:")) return value;
  if (/^https?:\/\//i.test(value)) {
    try {
      const file = await fetchPublic(value);
      const type = file.contentType.split(";")[0].trim().toLowerCase();
      if (file.status !== 200 || !type.startsWith(MIME_BY_KIND[kind])) {
        throw new BotApiError(400, "По ссылке не нашлось подходящего файла");
      }
      return `data:${type};base64,${file.body.toString("base64")}`;
    } catch (error) {
      if (error instanceof BotApiError) throw error;
      throw new BotApiError(400, error instanceof Error ? error.message : "Не удалось скачать файл");
    }
  }
  throw new BotApiError(400, "Файл — это data-URL, ссылка http(s) или файл в multipart-запросе");
}

export type BotSendInput = {
  text?: string;
  replyTo?: string;
  buttons?: MessageButton[][] | null;
  attachment?: { kind: MediaKind; dataUrl: string; name: string; width?: number; height?: number; round?: boolean } | null;
};

export type BotSendResult = { ok: true; messageId: string } | { ok: false; code: number; reason: string };

// Отправить сообщение от имени бота: правила доставки те же, что у людей
// (блокировка, права в канале), плюс правило ботов — первым в личку не писать.
export async function sendAsBot(botUserId: string, chatId: string, input: BotSendInput): Promise<BotSendResult> {
  const chat = memberChat(chatId, botUserId);
  if (!chat) return { ok: false, code: 400, reason: "Чат не найден или бот в нём не состоит" };
  if (chat.kind === "dm" && !stmt("SELECT 1 FROM messages WHERE chat_id = ? AND sender_id <> ? LIMIT 1").get(chatId, botUserId)) {
    return { ok: false, code: 403, reason: "Бот не может писать первым: пользователь ещё не запускал бота" };
  }
  const result = await sendMessage(chatId, botUserId, input.text ?? "", input.replyTo, input.attachment ?? null, null, {
    buttons: input.buttons ?? null,
  });
  if (!result.ok) {
    return { ok: false, code: /ограничил|заблокировал/i.test(result.reason) ? 403 : 400, reason: result.reason };
  }
  if (result.kind !== "sent") return { ok: false, code: 400, reason: "Отложенные сообщения ботам недоступны" };
  const sender = usersByIds([botUserId]).get(botUserId);
  void announceMessage({
    chatId,
    messageId: result.messageId,
    senderId: botUserId,
    senderUsername: sender?.username ?? null,
    text: input.text ?? "",
    attachment: input.attachment
      ? { kind: input.attachment.kind, name: input.attachment.name, round: input.attachment.round === true }
      : null,
    groupTitle: result.groupTitle,
    channelTitle: result.channelTitle,
    assistantChat: result.assistantChat,
    recipients: result.recipients,
  });
  return { ok: true, messageId: result.messageId };
}

async function sendAndShow(ctx: BotContext, chatId: string, input: BotSendInput): Promise<unknown> {
  // Не чаще 30 сообщений за 10 секунд в один чат — как ограничение Telegram, чтобы бот не заливал чат.
  const limited = await hitRateLimit(`bot-chat:${ctx.user.id}:${chatId}`, 30, 10);
  if (!limited.ok) throw new BotApiError(429, "Слишком много сообщений в этот чат", { retry_after: limited.retryAfter });
  const result = await sendAsBot(ctx.user.id, chatId, input);
  if (!result.ok) throw new BotApiError(result.code, result.reason);
  return messageObjectById(result.messageId, ctx.user.id);
}

function replyToOf(params: Params): string | undefined {
  return str(params.reply_to_message_id) || undefined;
}

async function sendMedia(ctx: BotContext, params: Params, field: string, kind: MediaKind, round = false) {
  const chatId = chatIdOf(params);
  const dataUrl = await resolveMedia(params[field], kind);
  const width = optionalInt(params, "width");
  const height = optionalInt(params, "height");
  return sendAndShow(ctx, chatId, {
    text: str(params.caption) ?? "",
    replyTo: replyToOf(params),
    buttons: parseReplyMarkup(params.reply_markup),
    attachment: {
      kind,
      dataUrl,
      name: str(params.file_name) ?? (kind === "image" ? "фото" : kind === "video" ? "видео" : "голосовое"),
      ...(width && height ? { width, height } : {}),
      ...(round ? { round: true } : {}),
    },
  });
}

/* ---------- Правка и удаление ---------- */

function ownMessage(ctx: BotContext, params: Params): { chatId: string; id: string; kind: string } {
  const chatId = chatIdOf(params);
  const id = requiredStr(params, "message_id");
  const chat = memberChat(chatId, ctx.user.id);
  const message = chat ? messageIn(chatId, id) : null;
  if (!chat || !message) throw new BotApiError(400, "Сообщение не найдено");
  if (message.senderId !== ctx.user.id) throw new BotApiError(403, "Бот правит только свои сообщения");
  return { chatId, id, kind: chat.kind };
}

async function editText(ctx: BotContext, params: Params): Promise<unknown> {
  const { chatId, id, kind } = ownMessage(ctx, params);
  const text = requiredStr(params, "text").trim();
  const limit = kind === "channel" ? MAX_CHANNEL_POST_LENGTH : MAX_MESSAGE_LENGTH;
  if (!text) throw new BotApiError(400, "Текст не может быть пустым");
  if (text.length > limit) throw new BotApiError(400, `Текст — не длиннее ${limit} символов`);
  const markup = parseReplyMarkup(params.reply_markup);
  write(() => {
    stmt("UPDATE messages SET text = ? WHERE id = ?").run(text, id);
    if (markup !== null) stmt("UPDATE messages SET buttons = ? WHERE id = ?").run(markup.length > 0 ? JSON.stringify(markup) : null, id);
  });
  return messageObjectById(id, ctx.user.id) ?? { chat: chatObject(chatId, ctx.user.id) };
}

async function editMarkup(ctx: BotContext, params: Params): Promise<unknown> {
  const { id } = ownMessage(ctx, params);
  const markup = parseReplyMarkup(params.reply_markup) ?? [];
  write(() => {
    stmt("UPDATE messages SET buttons = ? WHERE id = ?").run(markup.length > 0 ? JSON.stringify(markup) : null, id);
  });
  return messageObjectById(id, ctx.user.id);
}

/* ---------- Файлы ---------- */

// Файл вложения (data-URL строкой) — только из чатов, где бот состоит.
export function botFile(botUserId: string, messageId: string): { mime: string; data: Buffer; name: string } | null {
  const row = stmt(`
    SELECT md.mime AS mime, md.data AS data, m.att_name AS name FROM messages m
    JOIN chat_members cm ON cm.chat_id = m.chat_id AND cm.user_id = ?
    JOIN media md ON md.id = m.media_id
    WHERE m.id = ?`).get(botUserId, messageId) as { mime: string; data: Buffer; name: string | null } | undefined;
  return row ? { mime: row.mime, data: row.data, name: row.name ?? "файл" } : null;
}

function getFile(ctx: BotContext, params: Params): unknown {
  const id = requiredStr(params, "file_id");
  const file = botFile(ctx.user.id, id);
  if (!file) throw new BotApiError(400, "Файл не найден");
  return { file_id: id, file_size: file.data.length, file_path: `files/${id}` };
}

/* ---------- Кнопки: нажатие человеком ---------- */

export type PressResult = { ok: true; answer: CallbackAnswer | null } | { ok: false; status: number; reason: string };

// Человек нажал кнопку под сообщением бота: боту уходит callback_query, и
// клиент ждёт его answerCallbackQuery несколько секунд (ответ — всплывающая
// подсказка). BotFather отвечает сам.
export async function pressButton(userId: string, chatId: string, messageId: string, data: string): Promise<PressResult> {
  if (!memberChat(chatId, userId)) return { ok: false, status: 404, reason: "Чат не найден" };
  const message = messageIn(chatId, messageId);
  if (!message) return { ok: false, status: 404, reason: "Сообщение не найдено" };
  const known = (message.buttons ?? []).some((row) => row.some((b) => b.data === data));
  if (!known) return { ok: false, status: 400, reason: "Такой кнопки нет" };
  const sender = usersByIds([message.senderId]).get(message.senderId);
  if (!sender?.isBot) return { ok: false, status: 400, reason: "Кнопка не от бота" };
  if (sender.id !== BOTFATHER_ID && !botByUserId(sender.id)) return { ok: false, status: 400, reason: "Бот удалён" };
  const blocked = blockReason(userId, sender.id);
  if (blocked) return { ok: false, status: 403, reason: blocked };
  const limited = await hitRateLimit(`bot-press:${userId}`, 60, 60);
  if (!limited.ok) return { ok: false, status: 429, reason: "Слишком часто — подождите" };

  const queryId = write(() => enqueueCallback(sender.id, userId, messageId, data));
  if (!queryId) return { ok: false, status: 404, reason: "Сообщение не найдено" };
  const answer = await waitForCallbackAnswer(queryId, 3500);
  return { ok: true, answer };
}

/* ---------- Методы ---------- */

type Method = (ctx: BotContext, params: Params) => unknown | Promise<unknown>;

function botProfile(ctx: BotContext): unknown {
  return {
    ...userObject(ctx.user.id),
    description: ctx.bot.description,
    can_join_groups: true,
    can_read_all_group_messages: ctx.bot.readAllGroups,
  };
}

function webhookInfo(ctx: BotContext): unknown {
  const bot = botByUserId(ctx.user.id) ?? ctx.bot;
  return {
    url: bot.webhookUrl ?? "",
    pending_update_count: pendingUpdateCount(ctx.user.id),
    ...(bot.webhookError ? { last_error_date: Math.floor((bot.webhookErrorAt ?? 0) / 1000), last_error_message: bot.webhookError } : {}),
  };
}

const METHODS: Record<string, Method> = {
  getme: (ctx) => botProfile(ctx),

  async getupdates(ctx, params) {
    if (ctx.bot.webhookUrl) {
      throw new BotApiError(409, "Включён вебхук — getUpdates недоступен. Снимите вебхук методом deleteWebhook.");
    }
    const offset = optionalInt(params, "offset");
    const limit = Math.min(100, Math.max(1, optionalInt(params, "limit") ?? 100));
    const timeout = Math.min(50, Math.max(0, optionalInt(params, "timeout") ?? 0));
    let updates = takeUpdates(ctx.user.id, offset, limit);
    if (updates.length === 0 && timeout > 0) {
      await waitForUpdates(ctx.user.id, timeout * 1000, ctx.signal);
      if (ctx.signal?.aborted) return [];
      updates = takeUpdates(ctx.user.id, offset, limit);
    }
    const allowed = json(params.allowed_updates, "allowed_updates");
    return Array.isArray(allowed) && allowed.length > 0
      ? updates.filter((u) => allowed.some((kind) => typeof kind === "string" && kind in u))
      : updates;
  },

  setwebhook(ctx, params) {
    const url = str(params.url) ?? "";
    if (url === "") {
      setWebhookRecord(ctx.user.id, null, null);
      resetWebhookBackoff(ctx.user.id);
      return true;
    }
    if (!/^https:\/\//i.test(url)) throw new BotApiError(400, "Адрес вебхука — только https://");
    const checked = checkPublicUrl(url);
    if (!checked.ok) throw new BotApiError(400, checked.reason);
    const secret = str(params.secret_token) ?? null;
    if (secret !== null && !/^[A-Za-z0-9_-]{1,256}$/.test(secret)) {
      throw new BotApiError(400, "secret_token — 1–256 символов: латиница, цифры, «_» и «-»");
    }
    if (flag(params.drop_pending_updates)) stmt("DELETE FROM bot_updates WHERE bot_id = ?").run(ctx.user.id);
    setWebhookRecord(ctx.user.id, url, secret);
    resetWebhookBackoff(ctx.user.id);
    // Накопившиеся события уйдут сразу.
    void import("./bot-webhook").then((m) => m.flushWebhook(ctx.user.id)).catch(() => undefined);
    return true;
  },
  deletewebhook(ctx, params) {
    if (flag(params.drop_pending_updates)) stmt("DELETE FROM bot_updates WHERE bot_id = ?").run(ctx.user.id);
    setWebhookRecord(ctx.user.id, null, null);
    resetWebhookBackoff(ctx.user.id);
    return true;
  },
  getwebhookinfo: (ctx) => webhookInfo(ctx),

  sendmessage: (ctx, params) => {
    const text = requiredStr(params, "text");
    return sendAndShow(ctx, chatIdOf(params), {
      text,
      replyTo: replyToOf(params),
      buttons: parseReplyMarkup(params.reply_markup),
    });
  },
  sendphoto: (ctx, params) => sendMedia(ctx, params, "photo", "image"),
  sendvideo: (ctx, params) => sendMedia(ctx, params, "video", "video"),
  sendvoice: (ctx, params) => sendMedia(ctx, params, "voice", "audio"),
  sendvideonote: (ctx, params) => sendMedia(ctx, params, "video_note", "video", true),

  editmessagetext: editText,
  editmessagereplymarkup: editMarkup,
  async deletemessage(ctx, params) {
    const { chatId, id } = ownMessage(ctx, params);
    const result = await deleteMessage(chatId, id, ctx.user.id);
    if (!result.ok) throw new BotApiError(400, result.reason);
    return true;
  },

  async sendchataction(ctx, params) {
    const action = str(params.action) ?? "typing";
    const kind = action === "record_voice" ? "voice" : action === "record_video" || action === "record_video_note" ? "video" : "text";
    await setTyping(chatIdOf(params), ctx.user.id, kind);
    return true;
  },

  answercallbackquery(_ctx, params) {
    const id = requiredStr(params, "callback_query_id");
    const text = str(params.text);
    const url = str(params.url);
    if (text !== undefined && [...text].length > 200) throw new BotApiError(400, "text — не длиннее 200 символов");
    if (url !== undefined && !/^https?:\/\//i.test(url)) throw new BotApiError(400, "url — ссылка http:// или https://");
    answerCallback(id, { text, showAlert: flag(params.show_alert), url });
    return true;
  },

  setmycommands(ctx, params) {
    const checked = checkCommands(json(params.commands, "commands"));
    if (!checked.ok) throw new BotApiError(400, checked.reason);
    setBotCommands(ctx.user.id, checked.commands);
    return true;
  },
  getmycommands: (ctx) => (botByUserId(ctx.user.id) ?? ctx.bot).commands,
  deletemycommands(ctx) {
    setBotCommands(ctx.user.id, []);
    return true;
  },
  setmyname(ctx, params) {
    const name = checkBotName(requiredStr(params, "name"));
    if (!name.ok) throw new BotApiError(400, name.reason);
    setBotName(ctx.user.id, name.name);
    return true;
  },
  setmydescription(ctx, params) {
    const result = setBotDescription(ctx.user.id, str(params.description) ?? "");
    if (!result.ok) throw new BotApiError(400, result.reason);
    return true;
  },
  getmydescription: (ctx) => ({ description: (botByUserId(ctx.user.id) ?? ctx.bot).description }),

  async getchat(ctx, params) {
    const chatId = chatIdOf(params);
    const info = await getChatInfo(chatId, ctx.user.id);
    if (!info) throw new BotApiError(400, "Чат не найден или бот в нём не состоит");
    return { ...chatObject(chatId, ctx.user.id), members_count: info.membersCount };
  },
  async leavechat(ctx, params) {
    const chatId = chatIdOf(params);
    const result = await leaveGroup(chatId, ctx.user.id);
    if (!result.ok) throw new BotApiError(400, result.reason);
    return true;
  },
  async getchatmember(ctx, params) {
    const chatId = chatIdOf(params);
    const userId = requiredStr(params, "user_id");
    if (!memberOf(chatId, ctx.user.id)) throw new BotApiError(400, "Чат не найден или бот в нём не состоит");
    const member = memberOf(chatId, userId);
    const user = userObject(userId);
    if (!user) throw new BotApiError(400, "Пользователь не найден");
    return { user, status: !member ? "left" : member.admin ? "administrator" : "member" };
  },

  getfile: (ctx, params) => getFile(ctx, params),
};

export const METHOD_NAMES = Object.keys(METHODS);

export async function callBotMethod(name: string, params: Params, ctx: BotContext): Promise<unknown> {
  const method = METHODS[name.toLowerCase()];
  if (!method) throw new BotApiError(404, `Метод ${name} не найден`);
  return method(ctx, params);
}
