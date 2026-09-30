import { randomBytes } from "node:crypto";
import { sql, stmt } from "./db";

/*
  События для ботов: новое сообщение, правка, нажатие кнопки, добавление в
  группу. Складываются в очередь bot_updates (getUpdates отдаёт её боту, а
  вебхук — POST-ом) и будят ожидающие запросы. Только SQL: модуль зовёт
  rows.ts из каждого места, где создаётся сообщение, поэтому сюда нельзя
  тянуть chat-store и другие тяжёлые модули (круг импортов).

  Форма событий — как у Telegram Bot API, но id строковые; объекты
  from/chat/message описаны в docs/bots.md.
*/

export const BOTFATHER_ID = "botfather";
export const BOTFATHER_USERNAME = "botfather";

const MAX_PENDING_UPDATES = 1000; // дольше бот не отвечает — самые старые события выкидываем
const UPDATE_TTL_MS = 24 * 60 * 60 * 1000;

type Row = Record<string, unknown>;

type Shared = {
  waiters: Map<string, Set<() => void>>;
  callbacks: Map<string, (answer: CallbackAnswer | null) => void>;
};
const globalStore = globalThis as typeof globalThis & { __kilinBotBus?: Shared };
const bus: Shared = (globalStore.__kilinBotBus ??= { waiters: new Map(), callbacks: new Map() });

// Запись очереди без сигнала «база изменилась»: подтверждение getUpdates и
// доставка вебхука не должны каждый раз будить потоки /api/events всех клиентов.
export function quietly<T>(action: () => T): T {
  const db = sql();
  return db.inTransaction ? action() : db.transaction(action).immediate();
}

/* ---------- Объекты для ботов ---------- */

export type InlineButton = { text: string; callback_data?: string; url?: string };
type StoredButton = { text: string; data?: string; url?: string };

function parseButtons(raw: unknown): StoredButton[][] | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) && value.length > 0 ? (value as StoredButton[][]) : null;
  } catch {
    return null;
  }
}

export function inlineKeyboardOf(buttons: StoredButton[][]): InlineButton[][] {
  return buttons.map((row) =>
    row.map((b) => ({ text: b.text, ...(b.data !== undefined ? { callback_data: b.data } : {}), ...(b.url ? { url: b.url } : {}) })),
  );
}

export function userObject(id: string): Row | null {
  const row = stmt("SELECT id, username, first_name, last_name, is_bot FROM users WHERE id = ?").get(id) as
    | { id: string; username: string | null; first_name: string; last_name: string; is_bot: number }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    is_bot: row.is_bot === 1,
    first_name: row.first_name,
    ...(row.last_name ? { last_name: row.last_name } : {}),
    ...(row.username ? { username: row.username } : {}),
  };
}

// Чат глазами бота: в личном чате — человек, с которым бот говорит.
export function chatObject(chatId: string, botId: string): Row {
  const chat = stmt("SELECT id, kind, title FROM chats WHERE id = ?").get(chatId) as
    | { id: string; kind: string; title: string | null }
    | undefined;
  if (!chat) return { id: chatId, type: "private" };
  if (chat.kind === "group") return { id: chat.id, type: "group", title: chat.title ?? "Группа" };
  if (chat.kind === "channel") {
    const channel = stmt("SELECT username FROM channels WHERE chat_id = ?").get(chatId) as { username: string | null } | undefined;
    return {
      id: chat.id,
      type: "channel",
      title: chat.title ?? "Канал",
      ...(channel?.username ? { username: channel.username } : {}),
    };
  }
  const other = stmt("SELECT user_id FROM chat_members WHERE chat_id = ? AND user_id <> ? LIMIT 1").get(chatId, botId) as
    | { user_id: string }
    | undefined;
  const person = other ? userObject(other.user_id) : null;
  return {
    id: chat.id,
    type: "private",
    ...(person?.first_name ? { first_name: person.first_name } : {}),
    ...(person?.last_name ? { last_name: person.last_name } : {}),
    ...(person?.username ? { username: person.username } : {}),
  };
}

function attachmentObject(row: Row): Row | null {
  if (!row.media_id || !row.att_kind) return null;
  const kind = row.att_kind === "image" ? "photo" : row.att_kind === "audio" ? "voice" : row.att_round ? "video_note" : "video";
  return {
    type: kind,
    // По file_id (это id сообщения) файл забирает getFile.
    file_id: row.id,
    file_name: row.att_name ?? "файл",
    ...(row.att_width && row.att_height ? { width: row.att_width, height: row.att_height } : {}),
  };
}

// Сообщение (строка таблицы messages) глазами бота.
export function messageObject(row: Row, botId: string, depth = 0): Row {
  const buttons = parseButtons(row.buttons);
  const attachment = attachmentObject(row);
  const reply =
    depth === 0 && typeof row.reply_to === "string"
      ? (stmt("SELECT * FROM messages WHERE id = ?").get(row.reply_to) as Row | undefined)
      : undefined;
  return {
    message_id: row.id,
    from: userObject(String(row.sender_id)),
    chat: chatObject(String(row.chat_id), botId),
    date: Math.floor(Number(row.timestamp) / 1000),
    ...(row.text ? { text: row.text } : {}),
    ...(attachment ? { attachment } : {}),
    ...(row.album_id ? { media_group_id: row.album_id } : {}),
    ...(row.forwarded_from ? { forward_from: { username: row.forwarded_from } } : {}),
    ...(reply ? { reply_to_message: messageObject(reply, botId, 1) } : {}),
    ...(buttons ? { reply_markup: { inline_keyboard: inlineKeyboardOf(buttons) } } : {}),
  };
}

export function messageObjectById(messageId: string, botId: string): Row | null {
  const row = stmt("SELECT * FROM messages WHERE id = ?").get(messageId) as Row | undefined;
  return row ? messageObject(row, botId) : null;
}

/* ---------- Очередь событий ---------- */

// Событие в очередь бота (у BotFather своей очереди нет — он отвечает сам).
function push(botId: string, key: string, body: Row): void {
  const payload = { [key]: body };
  if (botId === BOTFATHER_ID) {
    setImmediate(() => {
      import("./botfather")
        .then((m) => m.handleBotFatherUpdate(payload))
        .catch((error) => console.error("[botfather]", error));
    });
    return;
  }
  stmt("INSERT INTO bot_updates (bot_id, created_at, payload) VALUES (?, ?, ?)").run(botId, Date.now(), JSON.stringify(payload));
  // Бот не забирает события — держим только свежие.
  stmt(
    "DELETE FROM bot_updates WHERE bot_id = ? AND id <= COALESCE((SELECT id FROM bot_updates WHERE bot_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?), 0)",
  ).run(botId, botId, MAX_PENDING_UPDATES);
  // Будим после фиксации транзакции: setImmediate выполнится, когда текущий синхронный код (с COMMIT) завершён.
  setImmediate(() => wake(botId));
}

function wake(botId: string): void {
  const waiting = bus.waiters.get(botId);
  if (waiting) for (const resume of [...waiting]) resume();
  const hook = stmt("SELECT webhook_url FROM bots WHERE user_id = ?").get(botId) as { webhook_url: string | null } | undefined;
  if (hook?.webhook_url) {
    import("./bot-webhook")
      .then((m) => m.flushWebhook(botId))
      .catch((error) => console.error("[bot-webhook]", error));
  }
}

// Ждёт новое событие бота (long polling); ms — не дольше, signal — клиент оборвал запрос.
export function waitForUpdates(botId: string, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const set = bus.waiters.get(botId) ?? new Set();
    bus.waiters.set(botId, set);
    function done() {
      clearTimeout(timer);
      set.delete(done);
      if (set.size === 0) bus.waiters.delete(botId);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    const timer = setTimeout(done, ms);
    set.add(done);
    signal?.addEventListener("abort", done, { once: true });
  });
}

export type StoredUpdate = { update_id: number } & Row;

// Забрать события для getUpdates. offset подтверждает всё, что раньше него.
export function takeUpdates(botId: string, offset: number | undefined, limit: number): StoredUpdate[] {
  return quietly(() => takeUpdatesNow(botId, offset, limit));
}

function takeUpdatesNow(botId: string, offset: number | undefined, limit: number): StoredUpdate[] {
  stmt("DELETE FROM bot_updates WHERE bot_id = ? AND created_at < ?").run(botId, Date.now() - UPDATE_TTL_MS);
  let from = 0;
  if (offset !== undefined && offset >= 0) {
    stmt("DELETE FROM bot_updates WHERE bot_id = ? AND id < ?").run(botId, offset);
    from = offset;
  } else if (offset !== undefined) {
    // Отрицательный offset: последние |offset| событий.
    const last = stmt("SELECT id FROM bot_updates WHERE bot_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?").get(
      botId,
      Math.min(Math.abs(offset), MAX_PENDING_UPDATES) - 1,
    ) as { id: number } | undefined;
    from = last?.id ?? 0;
    if (from > 0) stmt("DELETE FROM bot_updates WHERE bot_id = ? AND id < ?").run(botId, from);
  }
  const rows = stmt("SELECT id, payload FROM bot_updates WHERE bot_id = ? AND id >= ? ORDER BY id LIMIT ?").all(
    botId,
    from,
    limit,
  ) as { id: number; payload: string }[];
  return rows.map((r) => ({ update_id: r.id, ...(JSON.parse(r.payload) as Row) }));
}

export function pendingUpdateCount(botId: string): number {
  return (stmt("SELECT COUNT(*) AS n FROM bot_updates WHERE bot_id = ?").get(botId) as { n: number }).n;
}

/* ---------- Кто из ботов что получает ---------- */

type BotInChat = { bot_id: string; username: string | null; read_all: number; kind: string };

function botsInChat(chatId: string, exceptUserId: string): BotInChat[] {
  return stmt(`
    SELECT u.id AS bot_id, u.username AS username, COALESCE(b.read_all_groups, 0) AS read_all, c.kind AS kind
    FROM chat_members m
    JOIN users u ON u.id = m.user_id AND u.is_bot = 1
    JOIN chats c ON c.id = m.chat_id
    LEFT JOIN bots b ON b.user_id = u.id
    WHERE m.chat_id = ? AND m.user_id <> ? AND (b.user_id IS NOT NULL OR u.id = '${BOTFATHER_ID}')`).all(chatId, exceptUserId) as BotInChat[];
}

function isBotUser(userId: string): boolean {
  return (stmt("SELECT is_bot FROM users WHERE id = ?").get(userId) as { is_bot: number } | undefined)?.is_bot === 1;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Личные сообщения бот получает все. В группе (режим приватности): команды
// «/cmd» и «/cmd@бот», упоминание «@бот» и ответы на сообщения бота; если
// владелец выключил приватность — все сообщения.
function botWantsMessage(bot: BotInChat, row: Row): boolean {
  if (bot.kind === "dm") return true;
  if (bot.kind !== "group") return false;
  if (bot.read_all === 1) return true;
  const text = typeof row.text === "string" ? row.text : "";
  const name = bot.username ?? "";
  if (text.startsWith("/")) {
    const target = /^\/[A-Za-z0-9_]+@([\p{L}\p{N}_]+)/u.exec(text)?.[1];
    if (!target || target.toLowerCase() === name.toLowerCase()) return true;
  }
  if (name && new RegExp(`(?<![A-Za-z0-9_])@${escapeRegExp(name)}(?![A-Za-z0-9_])`, "i").test(text)) return true;
  if (typeof row.reply_to === "string") {
    const original = stmt("SELECT sender_id FROM messages WHERE id = ?").get(row.reply_to) as { sender_id: string } | undefined;
    if (original?.sender_id === bot.bot_id) return true;
  }
  return false;
}

// Новое сообщение в чате: боты-участники получают событие message.
export function enqueueMessageForBots(message: { id: string; chatId: string; senderId: string }): void {
  // Каналы, «Избранное» и служебные чаты ботам не доставляются — заодно не перебираем подписчиков канала.
  const kind = (stmt("SELECT kind FROM chats WHERE id = ?").get(message.chatId) as { kind: string } | undefined)?.kind;
  if (kind !== "dm" && kind !== "group") return;
  const bots = botsInChat(message.chatId, message.senderId);
  if (bots.length === 0 || isBotUser(message.senderId)) return; // боты друг друга не слышат
  const row = stmt("SELECT * FROM messages WHERE id = ?").get(message.id) as Row | undefined;
  if (!row) return;
  for (const bot of bots) {
    if (botWantsMessage(bot, row)) push(bot.bot_id, "message", messageObject(row, bot.bot_id));
  }
}

// Человек поправил сообщение — боты чата получают edited_message.
export function enqueueEditedForBots(messageId: string): void {
  const row = stmt("SELECT * FROM messages WHERE id = ?").get(messageId) as Row | undefined;
  if (!row) return;
  const senderId = String(row.sender_id);
  const bots = botsInChat(String(row.chat_id), senderId);
  if (bots.length === 0 || isBotUser(senderId)) return;
  for (const bot of bots) {
    if (botWantsMessage(bot, row)) push(bot.bot_id, "edited_message", messageObject(row, bot.bot_id));
  }
}

// Бота добавили в группу или убрали из неё.
export function enqueueMemberChange(chatId: string, userId: string, status: "member" | "left"): void {
  const bot = stmt("SELECT user_id FROM bots WHERE user_id = ?").get(userId) as { user_id: string } | undefined;
  if (!bot) return;
  const chat = stmt("SELECT kind FROM chats WHERE id = ?").get(chatId) as { kind: string } | undefined;
  if (chat?.kind !== "group") return;
  push(userId, "my_chat_member", {
    chat: chatObject(chatId, userId),
    date: Math.floor(Date.now() / 1000),
    new_status: status,
  });
}

/* ---------- Кнопки: нажатие и ответ бота ---------- */

export type CallbackAnswer = { text?: string; showAlert?: boolean; url?: string };

// Нажатие кнопки: событие callback_query боту. Возвращает id запроса.
export function enqueueCallback(botId: string, fromUserId: string, messageId: string, data: string): string | null {
  const row = stmt("SELECT * FROM messages WHERE id = ?").get(messageId) as Row | undefined;
  if (!row) return null;
  const id = randomBytes(8).toString("hex");
  push(botId, "callback_query", {
    id,
    from: userObject(fromUserId),
    message: messageObject(row, botId),
    data,
  });
  return id;
}

// Клиент ждёт ответа бота на нажатие (answerCallbackQuery) не дольше ms.
export function waitForCallbackAnswer(queryId: string, ms: number): Promise<CallbackAnswer | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      bus.callbacks.delete(queryId);
      resolve(null);
    }, ms);
    bus.callbacks.set(queryId, (answer) => {
      clearTimeout(timer);
      bus.callbacks.delete(queryId);
      resolve(answer);
    });
  });
}

// true — ответ принят (даже если клиент уже перестал ждать).
export function answerCallback(queryId: string, answer: CallbackAnswer): boolean {
  bus.callbacks.get(queryId)?.(answer);
  return true;
}
