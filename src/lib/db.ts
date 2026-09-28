import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/*
  Хранилище базы.

  На Vercel у serverless-функций нет постоянного диска, поэтому там база
  живёт в Upstash Redis (REST API, токены в переменных окружения
  UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN). Локально — файл
  .data/db.json, как и раньше: токенов нет, фолбэк прозрачен для кода.

  База — один JSON, и каждая запись переписывает его целиком. Чтобы два
  одновременных запроса не затирали друг друга, всё, что меняет базу,
  идёт через transaction(): в Redis запись проходит только если с момента
  чтения никто не успел записать (версия + Lua), иначе действие
  повторяется на свежих данных; с файлом действия просто идут по очереди.

  Частые мелкие отметки — «был в сети» и «печатает» — живут отдельно
  от JSON (хэши Redis или память процесса) и базу не переписывают.
*/

const DATA_DIR = path.join(process.cwd(), ".data");
const DB_FILE = path.join(DATA_DIR, "db.json");
const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const REDIS_KEY = "kilin:db";
const REDIS_VERSION_KEY = "kilin:db:ver";
const REDIS_SEEN_KEY = "kilin:seen";
const REDIS_TYPING_KEY = "kilin:typing";
// Счётчик «что-то поменялось помимо базы» (сейчас — «печатает»):
// по нему и версии базы поток /api/events понимает, что пора обновиться.
const REDIS_PULSE_KEY = "kilin:pulse";

const useRedis = Boolean(REDIS_URL && REDIS_TOKEN);

// Отдельные состояния (звонки) живут в Redis по своим ключам, минуя базу.
// Локально без Redis звонки работают через краткоживущее файловое хранилище.
export const redisEnabled = useRedis;

export async function redisCommand(command: string[]): Promise<unknown>;
export async function redisCommand(command: string[][]): Promise<unknown>;
export async function redisCommand(command: string[] | string[][]): Promise<unknown> {
  if (!useRedis) throw new Error("redis disabled");
  // Пачка команд идёт на /pipeline: корень REST API понимает только одну
  // команду и на массив массивов отвечает ошибкой.
  const pipeline = Array.isArray(command[0]);
  const response = await fetch(pipeline ? `${REDIS_URL}/pipeline` : (REDIS_URL as string), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${REDIS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Upstash ${response.status}`);
  if (pipeline) {
    const json = (await response.json()) as { result?: unknown }[];
    return json.map((item) => item.result ?? null);
  }
  const json = (await response.json()) as { result: unknown };
  return json.result;
}

export type User = {
  id: string;
  email: string;
  passwordHash: string;
  salt: string;
  username: string | null;
  firstName: string; // имя — обязательно после регистрации; "" у старых записей
  lastName: string; // фамилия — по желанию
  phone: string | null; // номер в формате E.164 (+79161234567) или null
  createdAt: number;
  lastSeenAt: number; // время последней активности; 0 — до появления поля
  bio: string;
  avatar: string | null; // data-URL картинки или null (показываем смайлик/инициалы)
  emoji: string | null; // смайлик-аватар
  color: string | null; // цвет фона аватарки из палитры
  gradient: number | null; // индекс готового градиента фона
};

export type Session = {
  token: string;
  userId: string;
  createdAt: number;
  // Откуда вошли — для списка «Устройства». Старые сессии без этих полей
  // заполняются при первом запросе обновлённого приложения.
  device?: string; // «iPhone 16 Pro»
  system?: string; // «iOS 26.1»
  app?: string; // «Kilin 1.4 (52)»
  ip?: string;
};

export type Chat = {
  id: string;
  kind?: "dm" | "group" | "saved" | "system"; // старые записи без kind — личные чаты
  members: string[]; // userId участников: пара в личном, один в «Избранном» и «Системных уведомлениях»
  // ---- только для групп ----
  title?: string; // название группы
  avatar?: string | null; // фото группы (data-URL)
  emoji?: string | null; // смайлик-аватар группы
  color?: string | null; // цвет фона аватарки из палитры
  gradient?: number | null; // индекс готового градиента
  adminIds?: string[]; // userId админов
  createdBy?: string;
  createdAt?: number;
  // ---- только для личных ----
  // Кто сам открыл этот личный чат. Пока в чате нет сообщений, он виден
  // только им: собеседник узнаёт о чате по первому сообщению, а не по клику.
  startedBy?: string[];
  mutedBy?: string[]; // userId тех, кто выключил уведомления этого чата
  typing?: { userId: string; until: number }[]; // кто печатает и до какого момента
  pinnedMessageIds?: string[]; // закреплённые сообщения, последнее закреплённое — в конце
};

export type Attachment = {
  kind: "image" | "video" | "audio";
  dataUrl: string;
  name: string;
  // Размер фото/видео в пикселях: клиент сразу ставит рамку нужной пропорции.
  width?: number;
  height?: number;
  // Видеосообщение («кружок»): квадратное видео, клиенты рисуют его кругом.
  round?: boolean;
};

export type Message = {
  id: string;
  chatId: string;
  senderId: string;
  text: string;
  timestamp: number;
  readBy: string[]; // userId тех, кто прочитал
  reactions: { emoji: string; userId: string }[];
  replyTo?: string; // id сообщения-оригинала, если это ответ
  attachment?: Attachment | null; // фото/видео
  edited?: boolean; // текст редактировали
  forwardedFrom?: string | null; // username автора оригинала, если сообщение переслано
  // id, который придумал клиент: повторная отправка того же сообщения
  // (обрыв связи, очередь неотправленных) не создаёт дубль.
  clientId?: string;
  transcript?: string; // расшифровка голосового (делает iOS на устройстве)
  // Фото и видео, отправленные вместе, — одна сетка-альбом. Каждое остаётся
  // отдельным сообщением (лимит размера запроса), клиенты склеивают подряд
  // идущие с одинаковым albumId.
  albumId?: string;
};

// Отложенное сообщение: уйдёт в чат, когда наступит sendAt.
export type ScheduledMessage = {
  id: string;
  chatId: string;
  senderId: string;
  text: string;
  replyTo?: string;
  attachment?: Attachment | null;
  sendAt: number;
  createdAt: number;
  clientId?: string;
};

// Папка чатов пользователя.
export type ChatFolder = { id: string; name: string; emoji: string | null; chatIds: string[] };

// Личные настройки списка чатов: закреплённые чаты и папки. Живут на
// сервере, чтобы веб и iOS показывали одно и то же.
export type UserPrefs = {
  userId: string;
  pinnedChats: string[];
  folders: ChatFolder[];
  assistantModel?: string; // модель Kilin, выбранная в скрытом меню (нет — по умолчанию)
};

export type PushSubscriptionRecord = {
  userId: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  createdAt: number;
};

// Токен устройства iOS для APNs: alert — обычные уведомления, voip — PushKit
// для входящих звонков. environment — sandbox у сборок из Xcode, production
// у TestFlight и App Store.
export type ApnsTokenRecord = {
  userId: string;
  // Сеанс, с которого зарегистрирован токен: завершили сеанс — токен убираем,
  // иначе уведомления продолжили бы приходить на отключённое устройство.
  sessionId?: string;
  token: string;
  kind: "alert" | "voip";
  environment: "sandbox" | "production";
  bundleId: string;
  createdAt: number;
};

// userId добавил contactId в свои контакты. Односторонняя связь, как
// в телефонной книге: собеседник об этом не узнаёт.
export type ContactRecord = { userId: string; contactId: string; createdAt: number };

// userId заблокировал blockedId: тот не может писать ему в личку и звонить.
export type BlockRecord = { userId: string; blockedId: string; createdAt: number };

export type ReportRecord = {
  id: string;
  reporterId: string;
  chatId: string | null;
  messageId: string | null;
  targetUserId: string | null;
  reason: string;
  createdAt: number;
};

export type Db = {
  users: User[];
  sessions: Session[];
  chats: Chat[];
  messages: Message[];
  pushSubscriptions?: PushSubscriptionRecord[];
  apnsTokens?: ApnsTokenRecord[];
  blocks?: BlockRecord[];
  reports?: ReportRecord[];
  scheduled?: ScheduledMessage[];
  userPrefs?: UserPrefs[];
  contacts?: ContactRecord[];
};

function normalize(parsed: Partial<Db>): Db {
  // Базы, созданные до появления полей, дозаполняем значениями по умолчанию.
  const chats = (parsed.chats ?? [])
    .filter((c) => Array.isArray(c.members) && c.members.length > 0)
    .map((c) => ({
      ...c,
      kind: c.kind ?? "dm",
      adminIds: c.adminIds ?? [],
      avatar: c.avatar ?? null,
      emoji: c.emoji ?? null,
      color: c.color ?? null,
      gradient: c.gradient ?? null,
      mutedBy: c.mutedBy ?? [],
      pinnedMessageIds: c.pinnedMessageIds ?? [],
      // «Печатает» подставляет loadDb из отдельного хранилища.
      typing: [],
    }));
  const chatIds = new Set(chats.map((c) => c.id));
  const messages = (parsed.messages ?? [])
    .filter((m) => chatIds.has(m.chatId))
    .map((m) => ({ ...m, reactions: m.reactions ?? [] }));
  const users = (parsed.users ?? []).map((u) => ({
    ...u,
    lastSeenAt: u.lastSeenAt ?? 0,
    firstName: u.firstName ?? "",
    lastName: u.lastName ?? "",
    phone: u.phone ?? null,
    bio: u.bio ?? "",
    avatar: u.avatar ?? null,
    emoji: u.emoji ?? null,
    color: u.color ?? null,
    gradient: u.gradient ?? null,
  }));
  return {
    users,
    sessions: parsed.sessions ?? [],
    chats,
    messages,
    pushSubscriptions: parsed.pushSubscriptions ?? [],
    apnsTokens: parsed.apnsTokens ?? [],
    blocks: parsed.blocks ?? [],
    reports: parsed.reports ?? [],
    scheduled: (parsed.scheduled ?? []).filter((m) => chatIds.has(m.chatId)),
    userPrefs: parsed.userPrefs ?? [],
    contacts: parsed.contacts ?? [],
  };
}

/* ----- «Был в сети» и «печатает»: отдельно от JSON ----- */

// Без Redis — в памяти процесса. На globalThis, потому что Next может
// загрузить этот модуль несколькими копиями (по одной на бандл роута).
type Ephemeral = { seen: Map<string, number>; typing: Map<string, number> };
type ChangeBus = { emitter: EventEmitter; counter: number };
const globalStore = globalThis as typeof globalThis & {
  __kilinEphemeral?: Ephemeral;
  __kilinQueue?: Promise<unknown>;
  __kilinBus?: ChangeBus;
};
const ephemeral: Ephemeral = (globalStore.__kilinEphemeral ??= {
  seen: new Map(),
  typing: new Map(),
});

const typingField = (chatId: string, userId: string) => `${chatId}|${userId}`;

/* ----- Сигнал «что-то изменилось» для потока /api/events ----- */

// В пределах процесса — событие (поток просыпается сразу), между
// процессами (Vercel) — версия базы и счётчик в Redis, их поток сверяет сам.
const bus: ChangeBus = (globalStore.__kilinBus ??= (() => {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  return { emitter, counter: 0 };
})());

function signalChange(): void {
  bus.counter += 1;
  bus.emitter.emit("change");
}

export function onLocalChange(listener: () => void): () => void {
  bus.emitter.on("change", listener);
  return () => bus.emitter.off("change", listener);
}

// Отпечаток состояния: поменялся — клиентам пора перечитать данные.
export async function changeVersion(): Promise<string> {
  if (useRedis) {
    const [version, pulse] = (await redisCommand([
      ["GET", REDIS_VERSION_KEY],
      ["GET", REDIS_PULSE_KEY],
    ])) as [string | null, string | null];
    return `${version ?? 0}.${pulse ?? 0}`;
  }
  return String(bus.counter);
}

function hashToMap(raw: unknown): Map<string, number> {
  // HGETALL в REST API приходит плоским массивом [поле, значение, ...].
  const map = new Map<string, number>();
  if (!Array.isArray(raw)) return map;
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const value = Number(raw[i + 1]);
    if (Number.isFinite(value)) map.set(String(raw[i]), value);
  }
  return map;
}

function applyEphemeral(db: Db, seen: Map<string, number>, typing: Map<string, number>): void {
  for (const user of db.users) {
    const at = seen.get(user.id);
    if (at && at > user.lastSeenAt) user.lastSeenAt = at;
  }
  const now = Date.now();
  const byChat = new Map<string, { userId: string; until: number }[]>();
  for (const [field, until] of typing) {
    if (until <= now) continue;
    const split = field.lastIndexOf("|");
    const chatId = field.slice(0, split);
    const list = byChat.get(chatId) ?? [];
    list.push({ userId: field.slice(split + 1), until });
    byChat.set(chatId, list);
  }
  for (const chat of db.chats) {
    chat.typing = (byChat.get(chat.id) ?? []).filter((t) => chat.members.includes(t.userId));
  }
}

export async function markSeen(userId: string): Promise<void> {
  const now = Date.now();
  if (useRedis) {
    await redisCommand(["HSET", REDIS_SEEN_KEY, userId, String(now)]);
    return;
  }
  ephemeral.seen.set(userId, now);
}

export async function markTyping(chatId: string, userId: string, until: number): Promise<void> {
  const field = typingField(chatId, userId);
  if (useRedis) {
    const raw = await redisCommand(["HGETALL", REDIS_TYPING_KEY]);
    const now = Date.now();
    const expired = [...hashToMap(raw)].filter(([, t]) => t <= now).map(([f]) => f);
    const commands: string[][] = [
      ["HSET", REDIS_TYPING_KEY, field, String(until)],
      ["INCR", REDIS_PULSE_KEY],
    ];
    if (expired.length > 0) commands.push(["HDEL", REDIS_TYPING_KEY, ...expired]);
    await redisCommand(commands);
    signalChange();
    return;
  }
  for (const [f, t] of ephemeral.typing) if (t <= Date.now()) ephemeral.typing.delete(f);
  ephemeral.typing.set(field, until);
  signalChange();
}

/* ----- Чтение и запись ----- */

export class DbConflictError extends Error {
  constructor() {
    super("db changed concurrently");
  }
}

// Версия базы на момент чтения — по ней saveDb проверяет, что никто не записал раньше.
const loadedVersion = new WeakMap<Db, string>();

export async function loadDb(): Promise<Db> {
  if (useRedis) {
    try {
      const [raw, version, seen, typing] = (await redisCommand([
        ["GET", REDIS_KEY],
        ["GET", REDIS_VERSION_KEY],
        ["HGETALL", REDIS_SEEN_KEY],
        ["HGETALL", REDIS_TYPING_KEY],
      ])) as [string | null, string | null, unknown, unknown];
      const db = normalize(raw ? (JSON.parse(raw) as Partial<Db>) : {});
      applyEphemeral(db, hashToMap(seen), hashToMap(typing));
      loadedVersion.set(db, version ?? "0");
      return db;
    } catch {
      // Redis недоступен — отдаём пустую базу, чтобы роут не падал.
      // Версии у неё нет, и saveDb её не запишет поверх настоящей.
      return normalize({});
    }
  }

  await mkdir(DATA_DIR, { recursive: true });
  let db: Db;
  try {
    const raw = await readFile(DB_FILE, "utf8");
    db = normalize(JSON.parse(raw) as Partial<Db>);
  } catch {
    db = normalize({});
  }
  applyEphemeral(db, ephemeral.seen, ephemeral.typing);
  return db;
}

// Запись, только если версия не изменилась с момента чтения.
const SAVE_IF_UNCHANGED = `
local current = redis.call('GET', KEYS[2]) or '0'
if current ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2])
redis.call('INCR', KEYS[2])
return 1`;

function serialize(db: Db, pretty: boolean): string {
  // «Печатает» не храним в JSON: у него своё хранилище.
  const plain = { ...db, chats: db.chats.map((c) => ({ ...c, typing: [] })) };
  return pretty ? JSON.stringify(plain, null, 2) : JSON.stringify(plain);
}

export async function saveDb(db: Db): Promise<void> {
  if (useRedis) {
    const version = loadedVersion.get(db);
    if (version === undefined) throw new Error("База прочитана без Redis — не записываем");
    const saved = await redisCommand([
      "EVAL",
      SAVE_IF_UNCHANGED,
      "2",
      REDIS_KEY,
      REDIS_VERSION_KEY,
      version,
      serialize(db, false),
    ]);
    if (Number(saved) !== 1) throw new DbConflictError();
    loadedVersion.set(db, String(Number(version) + 1));
    signalChange();
    return;
  }

  await mkdir(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + ".tmp";
  await writeFile(tmp, serialize(db, true));
  await rename(tmp, DB_FILE);
  signalChange();
}

/* ----- Транзакции ----- */

const insideTransaction = new AsyncLocalStorage<true>();
const MAX_ATTEMPTS = 8;

// Оборачивает действие «прочитал базу → поменял → записал».
// Redis: при конфликте версий действие повторяется на свежих данных.
// Файл: действия выстраиваются в одну очередь на процесс.
// Вложенный вызов выполняется внутри внешнего, без новой очереди.
export function transaction<Args extends unknown[], Result>(
  action: (...args: Args) => Promise<Result>,
): (...args: Args) => Promise<Result> {
  return (...args: Args) => {
    if (insideTransaction.getStore()) return action(...args);

    if (useRedis) {
      return insideTransaction.run(true, async () => {
        for (let attempt = 1; ; attempt++) {
          try {
            return await action(...args);
          } catch (error) {
            if (!(error instanceof DbConflictError) || attempt >= MAX_ATTEMPTS) throw error;
            await new Promise((r) => setTimeout(r, Math.random() * 40 * attempt));
          }
        }
      });
    }

    const previous = globalStore.__kilinQueue ?? Promise.resolve();
    const run = previous
      .catch(() => undefined)
      .then(() => insideTransaction.run(true, () => action(...args)));
    globalStore.__kilinQueue = run.catch(() => undefined);
    return run;
  };
}
