import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { loadDb, markTyping, onLocalChange, saveDb, transaction, type Message } from "./db";
import { LlmError, llmConfig, streamCompletion } from "./assistant-llm";
import { buildContext, buildSystemPrompt, plainPreview, validTimeZone } from "./assistant-prompt";
import { pushToUser } from "./push";
import { hitRateLimit } from "./rate-limit";
import { SUPPORT_DISPLAY_NAME, SUPPORT_USER_ID, SUPPORT_USERNAME } from "./support";

/*
  Ответы Kilin.

  Пользователь пишет в чат с Kilin обычным сообщением (очередь iOS, «Поделиться»,
  ответ из уведомления, отложенное — всё одинаково). Сервер через короткую паузу
  (вдруг следом придёт ещё сообщение или фото альбома) запускает генерацию.
  Её ход — «думает», куски текста — рассылается подписчикам потока
  GET /api/chats/<id>/assistant, в базу пишется только готовый ответ.
  Новое сообщение во время ответа отменяет его и запускает новый — уже
  с учётом всего сказанного.

  Состояние живёт в памяти процесса (служба kilin-api — один процесс).
  Если процессов несколько, ответ всё равно придёт — просто без потока.
*/

export type AssistantPhase = "waiting" | "thinking" | "writing";

export type AssistantEvent =
  | { type: "state"; id: string; phase: AssistantPhase; text: string }
  | { type: "delta"; id: string; text: string }
  | { type: "done"; id: string; messageId: string | null }
  | { type: "error"; id: string; message: string }
  | { type: "idle" };

type Live = {
  id: string;
  chatId: string;
  userId: string;
  phase: AssistantPhase;
  text: string;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout> | null;
  typing: ReturnType<typeof setInterval> | null;
};

type Registry = {
  live: Map<string, Live>;
  errors: Map<string, { id: string; message: string; at: number }>;
  timeZones: Map<string, string>;
  emitter: EventEmitter;
};

const globalStore = globalThis as typeof globalThis & { __kilinAssistant?: Registry };
const registry: Registry = (globalStore.__kilinAssistant ??= (() => {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  return { live: new Map(), errors: new Map(), timeZones: new Map(), emitter };
})());

// Пауза перед ответом: успеть дослать второе сообщение или всё фото альбома.
export const ASSISTANT_DELAY_MS = 700;
export const ASSISTANT_ALBUM_DELAY_MS = 3000;
// Сколько ждать расшифровку голосового, которую делает iPhone.
const TRANSCRIPT_WAIT_MS = 25_000;
const TYPING_REFRESH_MS = 4000;
const MAX_REPLY_CHARS = 32_000;
const ERROR_TTL_MS = 10 * 60_000;
// Длиннее этого пользователь пишет только Kilin (людям — MAX_MESSAGE_LENGTH).
export const MAX_ASSISTANT_PROMPT_LENGTH = 4000;

function newId(): string {
  return randomBytes(8).toString("hex");
}

function emit(chatId: string, event: AssistantEvent): void {
  registry.emitter.emit(chatId, event);
}

function stateOf(live: Live): AssistantEvent {
  return { type: "state", id: live.id, phase: live.phase, text: live.text };
}

export function rememberTimeZone(userId: string, value: string | null): void {
  const zone = validTimeZone(value);
  if (zone) registry.timeZones.set(userId, zone);
}

// Подписка на ход ответа в чате: сразу приходит текущее состояние.
export function subscribeAssistant(chatId: string, listener: (event: AssistantEvent) => void): () => void {
  const live = registry.live.get(chatId);
  const error = registry.errors.get(chatId);
  if (live) listener(stateOf(live));
  else if (error && Date.now() - error.at < ERROR_TTL_MS) listener({ type: "error", id: error.id, message: error.message });
  else listener({ type: "idle" });
  registry.emitter.on(chatId, listener);
  return () => registry.emitter.off(chatId, listener);
}

export function isAssistantBusy(chatId: string): boolean {
  return registry.live.has(chatId);
}

/* ----- Запуск, остановка ----- */

export function scheduleAssistantReply(chatId: string, userId: string, delayMs = ASSISTANT_DELAY_MS): void {
  const previous = registry.live.get(chatId);
  if (previous) cancel(previous, "superseded");
  registry.errors.delete(chatId);

  const live: Live = {
    id: newId(),
    chatId,
    userId,
    phase: "waiting",
    text: "",
    controller: new AbortController(),
    timer: null,
    typing: null,
  };
  registry.live.set(chatId, live);
  emit(chatId, stateOf(live));
  startTyping(live);
  live.timer = setTimeout(() => {
    live.timer = null;
    void run(live);
  }, delayMs);
}

// «Стоп»: то, что успело прийти, сохраняется ответом.
export function stopAssistant(chatId: string): boolean {
  const live = registry.live.get(chatId);
  if (!live) return false;
  cancel(live, "stop");
  return true;
}

function cancel(live: Live, reason: "stop" | "superseded" | "cleared"): void {
  if (live.timer) {
    // Ещё не начали — и сохранять нечего.
    clearTimeout(live.timer);
    live.timer = null;
    live.controller.abort(reason);
    finish(live);
    if (reason !== "superseded") emit(live.chatId, { type: "done", id: live.id, messageId: null });
    return;
  }
  live.controller.abort(reason);
}

function startTyping(live: Live): void {
  const mark = () => void markTyping(live.chatId, SUPPORT_USER_ID, Date.now() + TYPING_REFRESH_MS + 2000).catch(() => undefined);
  mark();
  live.typing = setInterval(mark, TYPING_REFRESH_MS);
}

// Убирает запись о ходе ответа, если её ещё не заменил новый ответ.
function finish(live: Live): void {
  if (live.typing) clearInterval(live.typing);
  live.typing = null;
  if (registry.live.get(live.chatId) !== live) return;
  registry.live.delete(live.chatId);
  void markTyping(live.chatId, SUPPORT_USER_ID, Date.now()).catch(() => undefined);
}

function fail(live: Live, message: string): void {
  registry.errors.set(live.chatId, { id: live.id, message, at: Date.now() });
  emit(live.chatId, { type: "error", id: live.id, message });
}

function setPhase(live: Live, phase: AssistantPhase): void {
  if (live.phase === phase) return;
  live.phase = phase;
  emit(live.chatId, stateOf(live));
}

/* ----- Генерация ----- */

async function run(live: Live): Promise<void> {
  const { chatId, userId, controller } = live;
  if (controller.signal.aborted) return;
  // Клиент ждёт развязки: ответ, ошибку или «ничего не будет».
  let settled = false;
  const settle = (event: AssistantEvent) => {
    settled = true;
    emit(chatId, event);
  };

  try {
    const config = llmConfig();
    if (!config) {
      fail(live, "Kilin ещё не подключён к нейросети: на сервере нет ключа KILIN_AI_API_KEY");
      settled = true;
      return;
    }

    const limited = await checkLimits(userId);
    if (limited) {
      fail(live, limited);
      settled = true;
      return;
    }

    await markReadByAssistant(chatId, userId);
    await waitForTranscripts(chatId, userId, controller.signal);
    if (controller.signal.aborted) return;

    const db = await loadDb();
    const user = db.users.find((u) => u.id === userId);
    // Модель, выбранная в скрытом меню приложения.
    const chosen = (db.userPrefs ?? []).find((p) => p.userId === userId)?.assistantModel;
    if (chosen) config.model = chosen;
    const messages = buildContext(db, chatId, userId);
    if (!user || messages.length === 0 || messages[messages.length - 1].role !== "user") return;
    const system = buildSystemPrompt({
      firstName: user.firstName,
      username: user.username,
      timeZone: registry.timeZones.get(userId) ?? null,
    });

    let truncated = false;
    for await (const event of streamCompletion(config, system, messages, controller.signal)) {
      if (event.type === "thinking") {
        if (live.phase === "waiting") setPhase(live, "thinking");
      } else if (event.type === "text") {
        if (live.phase !== "writing") {
          // Начало ответа без пустых строк, которыми модели иногда его открывают.
          const text = live.text ? event.text : event.text.replace(/^\s+/, "");
          if (!text) continue;
          // Сначала смена фазы (снимок без текста), потом сам кусок —
          // иначе клиент получил бы его дважды: в снимке и в дельте.
          setPhase(live, "writing");
          live.text += text;
          emit(chatId, { type: "delta", id: live.id, text });
        } else {
          live.text += event.text;
          emit(chatId, { type: "delta", id: live.id, text: event.text });
        }
      } else if (event.type === "done") {
        truncated = event.truncated;
      }
    }

    const text = live.text.trim();
    if (!text) {
      fail(live, "Нейросеть вернула пустой ответ — попробуйте переформулировать");
      settled = true;
      return;
    }
    const messageId = await saveReply(chatId, truncated ? `${text}\n\n*…ответ получился длинным и обрезан. Напишите «продолжи».*` : text);
    settle({ type: "done", id: live.id, messageId });
    if (messageId) void notify(chatId, userId, messageId, text);
  } catch (error) {
    const reason = controller.signal.reason;
    if (controller.signal.aborted) {
      // «Стоп» оставляет начатый ответ; замена новым или очистка — нет.
      if (reason === "stop") {
        const text = live.text.trim();
        const messageId = text ? await saveReply(chatId, text).catch(() => null) : null;
        settle({ type: "done", id: live.id, messageId });
      }
      return;
    }
    const message = error instanceof LlmError ? error.message : "Kilin не смог ответить — попробуйте ещё раз";
    if (!(error instanceof LlmError)) console.error("[assistant]", error);
    // Оборвалось посреди ответа — начало всё равно полезно.
    const partial = live.text.trim();
    if (partial) {
      const messageId = await saveReply(chatId, partial).catch(() => null);
      emit(chatId, { type: "done", id: live.id, messageId });
    }
    fail(live, message);
    settled = true;
  } finally {
    // Отвечать не на что (нет вопроса) или остановили до первого слова.
    if (!settled && controller.signal.reason !== "superseded" && registry.live.get(chatId) === live) {
      emit(chatId, { type: "done", id: live.id, messageId: null });
    }
    finish(live);
  }
}

async function checkLimits(userId: string): Promise<string | null> {
  const hourly = positive(process.env.KILIN_AI_HOURLY_LIMIT, 60);
  const daily = positive(process.env.KILIN_AI_DAILY_LIMIT, 300);
  const hour = await hitRateLimit(`ai-hour:${userId}`, hourly, 3600);
  if (!hour.ok) return `Слишком много вопросов подряд: не больше ${hourly} в час. Продолжим через ${minutes(hour.retryAfter)}.`;
  const day = await hitRateLimit(`ai-day:${userId}`, daily, 86_400);
  if (!day.ok) return `На сегодня лимит ответов Kilin исчерпан (${daily} в сутки). Продолжим через ${minutes(day.retryAfter)}.`;
  return null;
}

function positive(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function minutes(seconds: number): string {
  const total = Math.max(1, Math.ceil(seconds / 60));
  if (total < 60) return `${total} мин.`;
  return `${Math.ceil(total / 60)} ч.`;
}

// Kilin «прочитал» — у сообщений пользователя появляются две галочки.
const markReadByAssistant = transaction(async function markReadByAssistant(chatId: string, userId: string) {
  const db = await loadDb();
  let changed = false;
  for (const m of db.messages) {
    if (m.chatId === chatId && m.senderId === userId && !m.readBy.includes(SUPPORT_USER_ID)) {
      m.readBy.push(SUPPORT_USER_ID);
      changed = true;
    }
  }
  if (changed) await saveDb(db);
});

// Голосовое без расшифровки: iPhone расшифровывает его сразу после отправки,
// ждём немного — иначе Kilin ответил бы, не зная, что сказано.
async function waitForTranscripts(chatId: string, userId: string, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + TRANSCRIPT_WAIT_MS;
  for (;;) {
    const db = await loadDb();
    const chat = db.messages.filter((m) => m.chatId === chatId).sort((a, b) => a.timestamp - b.timestamp);
    let lastAssistant = -1;
    chat.forEach((m, index) => {
      if (m.senderId === SUPPORT_USER_ID) lastAssistant = index;
    });
    const waiting = chat
      .slice(lastAssistant + 1)
      .some(
        (m) =>
          m.senderId === userId &&
          m.attachment?.kind === "audio" &&
          !m.transcript &&
          Date.now() - m.timestamp < TRANSCRIPT_WAIT_MS,
      );
    if (!waiting || Date.now() >= deadline || signal.aborted) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, Math.min(3000, Math.max(0, deadline - Date.now())));
      const off = onLocalChange(done);
      signal.addEventListener("abort", done, { once: true });
      function done() {
        clearTimeout(timer);
        off();
        signal.removeEventListener("abort", done);
        resolve();
      }
    });
  }
}

const saveReply = transaction(async function saveReply(chatId: string, text: string): Promise<string | null> {
  const db = await loadDb();
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat) return null;
  const message: Message = {
    id: randomBytes(10).toString("hex"),
    chatId,
    senderId: SUPPORT_USER_ID,
    text: text.length > MAX_REPLY_CHARS ? text.slice(0, MAX_REPLY_CHARS) + "…" : text,
    timestamp: Date.now(),
    readBy: [],
    reactions: [],
    attachment: null,
    forwardedFrom: null,
  };
  db.messages.push(message);
  await saveDb(db);
  return message.id;
});

async function notify(chatId: string, userId: string, messageId: string, text: string): Promise<void> {
  const db = await loadDb();
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat || (chat.mutedBy ?? []).includes(userId)) return;
  await pushToUser(userId, {
    title: SUPPORT_DISPLAY_NAME,
    body: plainPreview(text) || "Новое сообщение",
    chatId,
    tag: `kilin-${chatId}`,
    messageId,
    sender: SUPPORT_USERNAME,
  }).catch(() => undefined);
}

/* ----- Действия из приложения ----- */

// «Ответить заново»: последний ответ Kilin убирается, генерация — с начала.
export const regenerateAssistant = transaction(async function regenerateAssistant(
  chatId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const live = registry.live.get(chatId);
  if (live) cancel(live, "superseded");
  const db = await loadDb();
  const chat = db.messages.filter((m) => m.chatId === chatId).sort((a, b) => a.timestamp - b.timestamp);
  if (!chat.some((m) => m.senderId === userId)) return { ok: false, reason: "Сначала напишите Kilin вопрос" };
  const removed = new Set<string>();
  for (let i = chat.length - 1; i >= 0 && chat[i].senderId === SUPPORT_USER_ID; i--) removed.add(chat[i].id);
  if (removed.size > 0) {
    db.messages = db.messages.filter((m) => !removed.has(m.id));
    const target = db.chats.find((c) => c.id === chatId);
    if (target) target.pinnedMessageIds = (target.pinnedMessageIds ?? []).filter((id) => !removed.has(id));
    await saveDb(db);
  }
  scheduleAssistantReply(chatId, userId, 0);
  return { ok: true };
});

// «Очистить переписку»: Kilin забывает разговор.
export const clearAssistantChat = transaction(async function clearAssistantChat(chatId: string): Promise<void> {
  const live = registry.live.get(chatId);
  if (live) cancel(live, "cleared");
  registry.errors.delete(chatId);
  const db = await loadDb();
  const removed = new Set(db.messages.filter((m) => m.chatId === chatId).map((m) => m.id));
  db.messages = db.messages.filter((m) => m.chatId !== chatId);
  for (const m of db.messages) if (m.replyTo && removed.has(m.replyTo)) m.replyTo = undefined;
  const chat = db.chats.find((c) => c.id === chatId);
  if (chat) chat.pinnedMessageIds = [];
  db.scheduled = (db.scheduled ?? []).filter((m) => m.chatId !== chatId);
  await saveDb(db);
  emit(chatId, { type: "idle" });
});
