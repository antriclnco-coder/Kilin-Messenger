import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { markTyping, onLocalChange, stmt, write } from "./db";
import {
  chatById,
  deleteMessages,
  insertMessage,
  mapMessage,
  markChatRead,
  mediaById,
  memberOf,
  messagesByIds,
  userById,
  type MessageRow,
} from "./rows";
import {
  LlmError,
  llmConfig,
  parseArguments,
  streamCompletion,
  type LlmEvent,
  type LlmTool,
  type LlmToolCall,
  type LlmToolResult,
  type LlmTurn,
  type LlmUsage,
} from "./assistant-llm";
import { addRound, newTally, recordAiUsage, type UsageTally } from "./ai-usage";
import { formatSearchResults, openUrl, WebError, webSearch, webToolsEnabled } from "./web-tools";
import { buildContext, buildSystemPrompt, plainPreview, validTimeZone } from "./assistant-prompt";
import { DEFAULT_LANG, fill, parseLang, type Lang, type Localized } from "./i18n";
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

  Интернет: модель может искать (web_search) и открывать страницы
  (open_url) — свой «браузер» сервера, web-tools.ts. Пока идёт поиск, фаза —
  thinking, а в снимке состояния есть activity («Ищу: …»): старые сборки
  покажут «думает…», новые — что именно Kilin делает.

  Состояние живёт в памяти процесса (служба kilin-api — один процесс).
  Если процессов несколько, ответ всё равно придёт — просто без потока.
*/

export type AssistantPhase = "waiting" | "thinking" | "writing";

export type AssistantEvent =
  | { type: "state"; id: string; phase: AssistantPhase; text: string; activity?: string }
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
  // Что Kilin делает, пока нет текста: «Ищу: …», «Читаю сайт …».
  activity: string | null;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout> | null;
  typing: ReturnType<typeof setInterval> | null;
};

type Registry = {
  live: Map<string, Live>;
  errors: Map<string, { id: string; message: string; at: number }>;
  timeZones: Map<string, string>;
  languages: Map<string, Lang>;
  emitter: EventEmitter;
};

const globalStore = globalThis as typeof globalThis & { __kilinAssistant?: Registry };
const registry: Registry = (globalStore.__kilinAssistant ??= (() => {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  return { live: new Map(), errors: new Map(), timeZones: new Map(), languages: new Map(), emitter };
})());

// Пауза перед ответом: успеть дослать второе сообщение или всё фото альбома.
export const ASSISTANT_DELAY_MS = 700;
export const ASSISTANT_ALBUM_DELAY_MS = 3000;
// Сколько ждать расшифровку голосового, которую делает iPhone.
const TRANSCRIPT_WAIT_MS = 25_000;
const TYPING_REFRESH_MS = 4000;
const MAX_REPLY_CHARS = 32_000;
const ERROR_TTL_MS = 10 * 60_000;
// Kilin можно написать длиннее, чем человеку (людям — MAX_MESSAGE_LENGTH): вставить статью или документ.
export const MAX_ASSISTANT_PROMPT_LENGTH = 8000;

function newId(): string {
  return randomBytes(8).toString("hex");
}

function emit(chatId: string, event: AssistantEvent): void {
  registry.emitter.emit(chatId, event);
}

function stateOf(live: Live): AssistantEvent {
  return {
    type: "state",
    id: live.id,
    phase: live.phase,
    text: live.text,
    ...(live.activity ? { activity: live.activity } : {}),
  };
}

export function rememberTimeZone(userId: string, value: string | null): void {
  const zone = validTimeZone(value);
  if (zone) registry.timeZones.set(userId, zone);
}

// Язык интерфейса из Accept-Language: на нём Kilin отвечает по умолчанию и пишет про лимиты.
export function rememberLanguage(userId: string, header: string | null): void {
  const lang = parseLang(header);
  if (lang) registry.languages.set(userId, lang);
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
    activity: null,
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
  const mark = () => markTyping(live.chatId, SUPPORT_USER_ID, Date.now() + TYPING_REFRESH_MS + 2000);
  mark();
  live.typing = setInterval(mark, TYPING_REFRESH_MS);
}

// Убирает запись о ходе ответа, если её ещё не заменил новый ответ.
function finish(live: Live): void {
  if (live.typing) clearInterval(live.typing);
  live.typing = null;
  if (registry.live.get(live.chatId) !== live) return;
  registry.live.delete(live.chatId);
  markTyping(live.chatId, SUPPORT_USER_ID, Date.now());
}

function fail(live: Live, message: string): void {
  registry.errors.set(live.chatId, { id: live.id, message, at: Date.now() });
  emit(live.chatId, { type: "error", id: live.id, message });
}

function setPhase(live: Live, phase: AssistantPhase): void {
  if (live.phase === phase) return;
  live.phase = phase;
  if (phase === "writing") live.activity = null;
  emit(live.chatId, stateOf(live));
}

function setActivity(live: Live, activity: string): void {
  live.phase = "thinking";
  live.activity = activity;
  emit(live.chatId, stateOf(live));
}

/* ----- Генерация ----- */

async function run(live: Live): Promise<void> {
  const { chatId, userId, controller } = live;
  if (controller.signal.aborted) return;
  // Расход на нейросеть за этот ответ пишется в ai_usage — даже если ответ прервали.
  const tally = newTally();
  let usedModel = "";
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

    const limited = await checkLimits(userId, registry.languages.get(userId) ?? DEFAULT_LANG);
    if (limited) {
      fail(live, limited);
      settled = true;
      return;
    }

    markReadByAssistant(chatId);
    await waitForTranscripts(chatId, userId, controller.signal);
    if (controller.signal.aborted) return;

    const user = userById(userId);
    // Модель, выбранная в скрытом меню приложения.
    const chosen = (stmt("SELECT assistant_model FROM user_prefs WHERE user_id = ?").get(userId) as
      | { assistant_model: string | null }
      | undefined)?.assistant_model;
    if (chosen) config.model = chosen;
    usedModel = config.model;
    const messages = buildContext(contextSource(chatId), userId);
    if (!user || messages.length === 0 || messages[messages.length - 1].role !== "user") return;
    const tools = webToolsEnabled() && !toolsUnsupported() ? WEB_TOOLS : undefined;
    const system = buildSystemPrompt({
      firstName: user.firstName,
      username: user.username,
      timeZone: registry.timeZones.get(userId) ?? null,
      language: registry.languages.get(userId) ?? DEFAULT_LANG,
      web: tools !== undefined,
    });

    let truncated = false;
    const turns: LlmTurn[] = [...messages];
    let toolCallsUsed = 0;
    // После поиска ответ продолжается с новой строки, если что-то уже написано.
    let needsBreak = false;
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      let calls: LlmToolCall[] = [];
      let roundText = "";
      try {
        const source = streamCompletion(config, system, turns, controller.signal, tools);
        for await (const event of metered(tally, contextSize(system, turns, tools), source)) {
          if (event.type === "thinking") {
            if (live.phase === "waiting") setPhase(live, "thinking");
          } else if (event.type === "text") {
            roundText += event.text;
            if (live.phase !== "writing") {
              // Начало ответа без пустых строк, которыми модели иногда его открывают.
              let text = live.text ? event.text : event.text.replace(/^\s+/, "");
              if (!text) continue;
              if (needsBreak) {
                text = "\n\n" + text.replace(/^\s+/, "");
                needsBreak = false;
              }
              // Сначала смена фазы (снимок без текста), потом сам кусок —
              // иначе клиент получил бы его дважды: в снимке и в дельте.
              setPhase(live, "writing");
              live.text += text;
              emit(chatId, { type: "delta", id: live.id, text });
            } else {
              live.text += event.text;
              emit(chatId, { type: "delta", id: live.id, text: event.text });
            }
          } else if (event.type === "tool_calls") {
            calls = event.calls;
          } else if (event.type === "done") {
            truncated = event.truncated;
          }
        }
      } catch (error) {
        // Прокси не умеет инструменты — отвечаем без интернета и запоминаем это.
        if (tools && round === 0 && !live.text && error instanceof LlmError && (error.status === 400 || error.status === 422)) {
          markToolsUnsupported();
          const plain = streamCompletion(config, system, messages, controller.signal);
          for await (const event of metered(tally, contextSize(system, messages), plain)) {
            if (event.type === "text") {
              const text = live.text ? event.text : event.text.replace(/^\s+/, "");
              if (!text) continue;
              setPhase(live, "writing");
              live.text += text;
              emit(chatId, { type: "delta", id: live.id, text });
            } else if (event.type === "done") {
              truncated = event.truncated;
            }
          }
          break;
        }
        throw error;
      }
      if (calls.length === 0 || !tools) break;

      turns.push({
        role: "assistant",
        content: roundText ? [{ type: "text", text: roundText }] : [],
        toolCalls: calls,
      });
      const results: LlmToolResult[] = [];
      for (const call of calls) {
        if (controller.signal.aborted) return;
        toolCallsUsed += 1;
        tally.toolCalls += 1;
        // Лимит исчерпан — модель получает отказ и отвечает по уже найденному.
        const overLimit = round >= MAX_TOOL_ROUNDS - 1 || toolCallsUsed > MAX_TOOL_CALLS;
        results.push({
          id: call.id,
          name: call.name,
          content: overLimit
            ? "Лимит поиска на этот ответ исчерпан — ответь по уже найденному."
            : await runTool(live, call, controller.signal),
        });
      }
      if (controller.signal.aborted) return;
      turns.push({ role: "tool", results });
      if (live.text) needsBreak = true;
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
    if (usedModel) {
      try {
        recordAiUsage(userId, usedModel, tally);
      } catch (error) {
        console.error("[assistant] учёт затрат", error instanceof Error ? error.message : error);
      }
    }
  }
}

/* ----- Учёт расхода ----- */

// Размер запроса к API: символы текста (и схем инструментов) и число фото.
function contextSize(system: string, turns: LlmTurn[], tools?: LlmTool[]): { chars: number; images: number } {
  let chars = system.length + (tools ? JSON.stringify(tools).length : 0);
  let images = 0;
  for (const turn of turns) {
    if (turn.role === "tool") {
      for (const result of turn.results) chars += result.content.length;
      continue;
    }
    for (const part of turn.content) {
      if (part.type === "text") chars += part.text.length;
      else images += 1;
    }
    if (turn.role === "assistant") {
      for (const call of turn.toolCalls ?? []) chars += call.name.length + call.arguments.length;
    }
  }
  return { chars, images };
}

// Пропускает события запроса как есть и считает его расход: токены из ответа
// API или, если он их не прислал, оценку по тексту.
async function* metered(
  tally: UsageTally,
  input: { chars: number; images: number },
  source: AsyncGenerator<LlmEvent>,
): AsyncGenerator<LlmEvent> {
  let reported: LlmUsage | null = null;
  let outputChars = 0;
  let started = false;
  try {
    for await (const event of source) {
      started = true;
      if (event.type === "usage") {
        reported = event.usage;
        continue;
      }
      if (event.type === "text") outputChars += event.text.length;
      else if (event.type === "tool_calls") outputChars += event.calls.reduce((sum, c) => sum + c.name.length + c.arguments.length, 0);
      yield event;
    }
  } finally {
    // Запрос, отвергнутый до первого байта ответа, ничего не стоил.
    if (started) addRound(tally, reported, input.chars, outputChars, input.images);
  }
}

/* ----- Интернет: инструменты модели ----- */

const MAX_TOOL_ROUNDS = 6;
const MAX_TOOL_CALLS = 10;

const WEB_TOOLS: LlmTool[] = [
  {
    name: "web_search",
    description:
      "Поиск в интернете. Возвращает до 8 результатов: заголовок, адрес, фрагмент. Используй для свежих новостей, фактов, цен, расписаний, законов, документации и всего, в чём не уверен. Запрос — коротко, как в поисковике.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "Поисковый запрос" } },
      required: ["query"],
    },
  },
  {
    name: "open_url",
    description:
      "Открыть страницу по адресу и прочитать её текст (HTML, JSON, XML или простой текст; до 12 000 символов, в конце — ссылки со страницы). Используй, чтобы прочитать найденное в поиске или ссылку от собеседника.",
    parameters: {
      type: "object",
      properties: { url: { type: "string", description: "Полный адрес, начиная с http:// или https://" } },
      required: ["url"],
    },
  },
];

// Прокси нейросети отверг запрос с инструментами — какое-то время без них.
let toolsOffUntil = 0;
function toolsUnsupported(): boolean {
  return Date.now() < toolsOffUntil;
}
function markToolsUnsupported(): void {
  toolsOffUntil = Date.now() + 10 * 60_000;
  console.warn("[assistant] API не принял инструменты — Kilin отвечает без интернета 10 минут");
}

function hostOf(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, "");
  } catch {
    return raw.slice(0, 40);
  }
}

async function runTool(live: Live, call: LlmToolCall, signal: AbortSignal): Promise<string> {
  const args = parseArguments(call.arguments);
  try {
    if (call.name === "web_search") {
      const query = typeof args.query === "string" ? args.query.trim() : "";
      if (!query) return "Ошибка: пустой запрос.";
      setActivity(live, `Ищу: ${query.slice(0, 60)}`);
      return formatSearchResults(query, await webSearch(query, signal));
    }
    if (call.name === "open_url") {
      const url = typeof args.url === "string" ? args.url.trim() : "";
      if (!url) return "Ошибка: нет адреса.";
      setActivity(live, `Читаю ${hostOf(url)}`);
      return await openUrl(url, signal);
    }
    return `Ошибка: неизвестный инструмент ${call.name}.`;
  } catch (error) {
    if (signal.aborted) throw error;
    if (error instanceof WebError) return `Ошибка: ${error.message}`;
    console.error("[assistant] инструмент", call.name, error instanceof Error ? error.message : error);
    return "Ошибка: не удалось получить данные.";
  }
}

const LIMIT_TEXTS = {
  hour: {
    ru: "Слишком много вопросов подряд: не больше {0} в час. Продолжим через {1}.",
    uk: "Забагато запитань поспіль: не більше {0} на годину. Продовжимо через {1}.",
    en: "Too many questions in a row: no more than {0} per hour. We’ll continue in {1}.",
    de: "Zu viele Fragen hintereinander: höchstens {0} pro Stunde. Weiter geht es in {1}.",
    es: "Demasiadas preguntas seguidas: no más de {0} por hora. Seguimos en {1}.",
    fr: "Trop de questions à la suite : {0} par heure au maximum. On reprend dans {1}.",
    pt: "Perguntas demais seguidas: no máximo {0} por hora. Continuamos em {1}.",
    it: "Troppe domande di fila: al massimo {0} all’ora. Riprendiamo tra {1}.",
    tr: "Art arda çok fazla soru: saatte en fazla {0}. {1} sonra devam ederiz.",
    pl: "Zbyt wiele pytań z rzędu: najwyżej {0} na godzinę. Kontynuujemy za {1}.",
  },
  day: {
    ru: "На сегодня лимит ответов Kilin исчерпан ({0} в сутки). Продолжим через {1}.",
    uk: "На сьогодні ліміт відповідей Kilin вичерпано ({0} на добу). Продовжимо через {1}.",
    en: "Kilin’s reply limit for today is used up ({0} per day). We’ll continue in {1}.",
    de: "Das heutige Antwortlimit von Kilin ist erreicht ({0} pro Tag). Weiter geht es in {1}.",
    es: "Se agotó el límite de respuestas de Kilin para hoy ({0} al día). Seguimos en {1}.",
    fr: "La limite de réponses de Kilin pour aujourd’hui est atteinte ({0} par jour). On reprend dans {1}.",
    pt: "O limite de respostas do Kilin para hoje acabou ({0} por dia). Continuamos em {1}.",
    it: "Il limite di risposte di Kilin per oggi è esaurito ({0} al giorno). Riprendiamo tra {1}.",
    tr: "Kilin’in bugünkü yanıt sınırı doldu (günde {0}). {1} sonra devam ederiz.",
    pl: "Dzienny limit odpowiedzi Kilin został wyczerpany ({0} na dobę). Kontynuujemy za {1}.",
  },
  minutes: {
    ru: "{0} мин.", uk: "{0} хв.", en: "{0} min", de: "{0} Min.", es: "{0} min", fr: "{0} min",
    pt: "{0} min", it: "{0} min", tr: "{0} dk", pl: "{0} min",
  },
  hours: {
    ru: "{0} ч.", uk: "{0} год.", en: "{0} h", de: "{0} Std.", es: "{0} h", fr: "{0} h",
    pt: "{0} h", it: "{0} h", tr: "{0} sa", pl: "{0} godz.",
  },
} satisfies Record<string, Localized>;

async function checkLimits(userId: string, lang: Lang): Promise<string | null> {
  const hourly = positive(process.env.KILIN_AI_HOURLY_LIMIT, 60);
  const daily = positive(process.env.KILIN_AI_DAILY_LIMIT, 300);
  const hour = await hitRateLimit(`ai-hour:${userId}`, hourly, 3600);
  if (!hour.ok) return fill(LIMIT_TEXTS.hour[lang], hourly, wait(hour.retryAfter, lang));
  const day = await hitRateLimit(`ai-day:${userId}`, daily, 86_400);
  if (!day.ok) return fill(LIMIT_TEXTS.day[lang], daily, wait(day.retryAfter, lang));
  return null;
}

function positive(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function wait(seconds: number, lang: Lang): string {
  const total = Math.max(1, Math.ceil(seconds / 60));
  if (total < 60) return fill(LIMIT_TEXTS.minutes[lang], total);
  return fill(LIMIT_TEXTS.hours[lang], Math.ceil(total / 60));
}

// Последние сообщения чата для контекста (с запасом: в лимит идут только
// реплики пользователя и Kilin) и оригиналы ответов на них.
const CONTEXT_WINDOW = 200;

function contextSource(chatId: string) {
  const messages = (
    stmt("SELECT * FROM messages WHERE chat_id = ? ORDER BY seq DESC LIMIT ?").all(chatId, CONTEXT_WINDOW) as MessageRow[]
  )
    .reverse()
    .map(mapMessage);
  const replies = messagesByIds(messages.map((m) => m.replyTo).filter((id): id is string => id !== null));
  return { messages, replies, image: mediaById };
}

// Kilin «прочитал» — у сообщений пользователя появляются две галочки.
function markReadByAssistant(chatId: string): void {
  write(() => markChatRead(chatId, SUPPORT_USER_ID));
}

// Голосовое без расшифровки: iPhone расшифровывает его сразу после отправки,
// ждём немного — иначе Kilin ответил бы, не зная, что сказано.
async function waitForTranscripts(chatId: string, userId: string, signal: AbortSignal): Promise<void> {
  const deadline = Date.now() + TRANSCRIPT_WAIT_MS;
  for (;;) {
    // Сообщения после последнего ответа Kilin.
    const since = stmt(`
      SELECT * FROM messages WHERE chat_id = @chat AND seq > COALESCE(
        (SELECT MAX(seq) FROM messages WHERE chat_id = @chat AND sender_id = @kilin), 0)`).all({
      chat: chatId,
      kilin: SUPPORT_USER_ID,
    }) as MessageRow[];
    const waiting = since
      .map(mapMessage)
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

async function saveReply(chatId: string, text: string): Promise<string | null> {
  return write(() => {
    if (!chatById(chatId)) return null;
    return insertMessage({
      chatId,
      senderId: SUPPORT_USER_ID,
      text: text.length > MAX_REPLY_CHARS ? text.slice(0, MAX_REPLY_CHARS) + "…" : text,
    }).id;
  });
}

async function notify(chatId: string, userId: string, messageId: string, text: string): Promise<void> {
  const member = memberOf(chatId, userId);
  if (!member || member.muted) return;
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
export async function regenerateAssistant(
  chatId: string,
  userId: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const live = registry.live.get(chatId);
  if (live) cancel(live, "superseded");
  const asked = stmt("SELECT 1 FROM messages WHERE chat_id = ? AND sender_id = ? LIMIT 1").get(chatId, userId);
  if (!asked) return { ok: false, reason: "Сначала напишите Kilin вопрос" };
  write(() => {
    // Хвост ответов Kilin после последней реплики человека.
    const tail = (
      stmt(`
        SELECT id FROM messages WHERE chat_id = @chat AND sender_id = @kilin AND seq > COALESCE(
          (SELECT MAX(seq) FROM messages WHERE chat_id = @chat AND sender_id <> @kilin), 0)`).all({
        chat: chatId,
        kilin: SUPPORT_USER_ID,
      }) as {
        id: string;
      }[]
    ).map((r) => r.id);
    deleteMessages(chatId, tail);
  });
  scheduleAssistantReply(chatId, userId, 0);
  return { ok: true };
}

// «Очистить переписку»: Kilin забывает разговор.
export async function clearAssistantChat(chatId: string): Promise<void> {
  const live = registry.live.get(chatId);
  if (live) cancel(live, "cleared");
  registry.errors.delete(chatId);
  write(() => {
    const ids = (stmt("SELECT id FROM messages WHERE chat_id = ?").all(chatId) as { id: string }[]).map((r) => r.id);
    deleteMessages(chatId, ids);
    const media = (
      stmt("SELECT media_id FROM scheduled WHERE chat_id = ? AND media_id IS NOT NULL").all(chatId) as { media_id: string }[]
    ).map((r) => r.media_id);
    stmt("DELETE FROM scheduled WHERE chat_id = ?").run(chatId);
    stmt("UPDATE chats SET pinned_message_ids = '[]' WHERE id = ?").run(chatId);
    stmt(`
      DELETE FROM media WHERE id IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM messages WHERE media_id = media.id)
        AND NOT EXISTS (SELECT 1 FROM scheduled WHERE media_id = media.id)`).run(JSON.stringify(media));
  });
  emit(chatId, { type: "idle" });
}
