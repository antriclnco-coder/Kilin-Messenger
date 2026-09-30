import Database from "better-sqlite3";
import { EventEmitter } from "node:events";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { importJsonIfPresent } from "./db-import";
import { migrate } from "./db-schema";

/*
  Хранилище — локальная SQLite (`.data/kilin.db`, драйвер better-sqlite3).

  Запросы синхронные и идут в одном процессе (служба kilin-api), поэтому
  всё, что меняет базу, делается внутри write(): это транзакция SQLite
  (BEGIN IMMEDIATE … COMMIT), она атомарна и не пересекается с другими —
  между её шагами нет await. Асинхронное (scrypt, сеть) делается до или
  после write(), никогда внутри.

  Индексы по чату и по пользователю: запрос читает только нужные строки,
  а не всю базу. Вложения — BLOB в таблице media (не base64 в JSON).

  При первом запуске, если есть старая `.data/db.json`, она переносится
  в SQLite (db-import.ts) и сохраняется рядом как `db.json.migrated-<время>`.

  Частые мелкие отметки — «был в сети» и «печатает» — живут в памяти
  процесса; «был в сети» пишется в базу не чаще раза в минуту на человека.
*/

export const DATA_DIR = process.env.KILIN_DATA_DIR ?? path.join(process.cwd(), ".data");
export const DB_FILE = path.join(DATA_DIR, "kilin.db");
export const LEGACY_JSON_FILE = path.join(DATA_DIR, "db.json");

/* ----- Типы строк, которые отдают модули наружу ----- */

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
  lastSeenAt: number; // время последней активности; 0 — ни разу
  bio: string;
  avatar: string | null; // data-URL картинки или null (показываем смайлик/инициалы)
  emoji: string | null; // смайлик-аватар
  color: string | null; // цвет фона аватарки из палитры
  gradient: number | null; // индекс готового градиента фона
  isBot: boolean; // бот: без входа, пишет через Bot API (bots.ts)
};

export type Session = {
  token: string;
  userId: string;
  createdAt: number;
  // Откуда вошли — для списка «Устройства».
  device?: string; // «iPhone 16 Pro»
  system?: string; // «iOS 26.1»
  app?: string; // «Kilin 1.4 (52)»
  ip?: string;
};

export type ChatKind = "dm" | "group" | "channel" | "saved" | "system";

export type Chat = {
  id: string;
  kind: ChatKind;
  title: string | null; // название группы или канала
  avatar: string | null; // фото группы (data-URL)
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  createdBy: string | null;
  createdAt: number;
  pinnedMessageIds: string[]; // закреплённые сообщения, последнее закреплённое — в конце
};

// Участник чата. Для лички started — сам открыл чат (пока в нём нет
// сообщений, он виден только ему); readSeq — до какого сообщения прочитано.
export type Member = {
  chatId: string;
  userId: string;
  admin: boolean;
  muted: boolean;
  started: boolean;
  readSeq: number;
  // Права админа канала (битовая маска, channels.ts); у остальных — 0.
  rights: number;
};

// Вложение без самих байтов: байты — в таблице media по mediaId.
export type Attachment = {
  kind: "image" | "video" | "audio";
  name: string;
  mediaId: string;
  // Размер фото/видео в пикселях: клиент сразу ставит рамку нужной пропорции.
  width?: number;
  height?: number;
  // Видеосообщение («кружок»): квадратное видео, клиенты рисуют его кругом.
  round?: boolean;
};

export type Message = {
  seq: number; // порядок в базе: по нему лента и прочитанность
  id: string;
  chatId: string;
  senderId: string;
  text: string;
  timestamp: number;
  replyTo: string | null; // id сообщения-оригинала, если это ответ
  attachment: Attachment | null;
  edited: boolean;
  forwardedFrom: string | null; // username автора оригинала, если сообщение переслано
  // id, который придумал клиент: повторная отправка того же сообщения
  // (обрыв связи, очередь неотправленных) не создаёт дубль.
  clientId: string | null;
  transcript: string | null; // расшифровка голосового (делает iOS на устройстве)
  // Фото и видео, отправленные вместе, — одна сетка-альбом.
  albumId: string | null;
  // Уникальные просмотры поста канала (в остальных чатах — 0).
  views: number;
  // Кнопки под сообщением бота (строки кнопок); у остальных сообщений — null.
  buttons: MessageButton[][] | null;
};

// Кнопка под сообщением бота: нажатие отправляет боту data, а url открывает ссылку.
export type MessageButton = { text: string; data?: string; url?: string };

// Отложенное сообщение: уйдёт в чат, когда наступит sendAt.
export type ScheduledMessage = {
  id: string;
  chatId: string;
  senderId: string;
  text: string;
  replyTo: string | null;
  attachment: Attachment | null;
  sendAt: number;
  createdAt: number;
  clientId: string | null;
};

// Папка чатов пользователя.
export type ChatFolder = { id: string; name: string; emoji: string | null; chatIds: string[] };

// Личные настройки списка чатов: закреплённые чаты и папки.
export type UserPrefs = {
  userId: string;
  pinnedChats: string[];
  folders: ChatFolder[];
  assistantModel?: string; // модель Kilin, выбранная в скрытом меню (нет — по умолчанию)
};

// Токен устройства iOS для APNs: alert — обычные уведомления, voip — PushKit
// для входящих звонков. environment — sandbox у сборок из Xcode, production
// у TestFlight и App Store.
export type ApnsTokenRecord = {
  userId: string;
  // Сеанс, с которого зарегистрирован токен: завершили сеанс — токен убираем.
  sessionId?: string;
  token: string;
  kind: "alert" | "voip";
  environment: "sandbox" | "production";
  bundleId: string;
  createdAt: number;
};

/* ----- Подключение ----- */

type Store = {
  db: Database.Database | null;
  statements: Map<string, Database.Statement>;
};

type ChangeBus = { emitter: EventEmitter; counter: number };

type Ephemeral = {
  seen: Map<string, number>;
  seenSaved: Map<string, number>;
  typing: Map<string, Map<string, TypingMark>>; // chatId → userId → что делает и до какого момента
};

// Что делает участник: пишет текст, записывает голосовое или кружок.
export type TypingKind = "text" | "voice" | "video";
type TypingMark = { until: number; kind: TypingKind };

// На globalThis: Next может загрузить модуль несколькими копиями (по одной
// на бандл роута), а соединение с базой и шина событий должны быть одни.
const globalStore = globalThis as typeof globalThis & {
  __kilinSqlite?: Store;
  __kilinEphemeral?: Ephemeral;
  __kilinBus?: ChangeBus;
};
const store: Store = (globalStore.__kilinSqlite ??= { db: null, statements: new Map() });

function open(): Database.Database {
  mkdirSync(DATA_DIR, { recursive: true });
  const db = new Database(DB_FILE);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.pragma("temp_store = MEMORY");
  db.pragma("cache_size = -65536"); // 64 МБ кэша страниц
  migrate(db);
  // Старая база-JSON переносится, пока новая пуста: если перенос упал,
  // следующий запуск попробует снова.
  importJsonIfPresent(db, LEGACY_JSON_FILE);
  return db;
}

// Соединение открывается при первом запросе, а не при импорте модуля:
// `next build` загружает маршруты и не должен создавать базу.
export function sql(): Database.Database {
  if (!store.db) {
    store.db = open();
    store.statements.clear();
  }
  return store.db;
}

// Подготовленный запрос из кэша: разбор SQL — один раз на процесс.
export function stmt(source: string): Database.Statement {
  let prepared = store.statements.get(source);
  if (!prepared) {
    prepared = sql().prepare(source);
    store.statements.set(source, prepared);
  }
  return prepared;
}

function totalChanges(): number {
  return (stmt("SELECT total_changes() AS n").get() as { n: number }).n;
}

// Изменение базы: одна транзакция SQLite. Если что-то записано — будит
// потоки /api/events. Внутри — только синхронный код. Вложенный вызов
// становится точкой сохранения внешней транзакции.
export function write<T>(action: () => T): T {
  const db = sql();
  if (db.inTransaction) return db.transaction(action)();
  const before = totalChanges();
  const result = db.transaction(action).immediate();
  if (totalChanges() !== before) signalChange();
  return result;
}

// Чтение нескольких запросов как одного снимка базы.
export function read<T>(action: () => T): T {
  const db = sql();
  if (db.inTransaction) return action();
  return db.transaction(action).deferred();
}

// Список id как один параметр запроса: `IN (SELECT value FROM json_each(?))`.
export function idList(ids: Iterable<string>): string {
  return JSON.stringify([...new Set(ids)]);
}

// Для тестов и скриптов: закрыть соединение (следующий запрос откроет заново).
export function closeDb(): void {
  store.db?.close();
  store.db = null;
  store.statements.clear();
}

/* ----- Сигнал «что-то изменилось» для потока /api/events ----- */

const bus: ChangeBus = (globalStore.__kilinBus ??= (() => {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  return { emitter, counter: 0 };
})());

export function signalChange(): void {
  bus.counter += 1;
  bus.emitter.emit("change");
}

export function onLocalChange(listener: () => void): () => void {
  bus.emitter.on("change", listener);
  return () => bus.emitter.off("change", listener);
}

// Отпечаток состояния: поменялся — клиентам пора перечитать данные.
export function changeVersion(): string {
  return String(bus.counter);
}

/* ----- «Был в сети» и «печатает»: в памяти процесса ----- */

const ephemeral: Ephemeral = (globalStore.__kilinEphemeral ??= {
  seen: new Map(),
  seenSaved: new Map(),
  typing: new Map(),
});

const SEEN_PERSIST_MS = 60_000;

export function markSeen(userId: string): void {
  const now = Date.now();
  ephemeral.seen.set(userId, now);
  // В базу — не чаще раза в минуту: «был в сети» переживёт перезапуск,
  // а частые опросы не превращаются в запись на каждый запрос.
  if (now - (ephemeral.seenSaved.get(userId) ?? 0) >= SEEN_PERSIST_MS) {
    ephemeral.seenSaved.set(userId, now);
    stmt("UPDATE users SET last_seen_at = ? WHERE id = ? AND last_seen_at < ?").run(now, userId, now);
  }
}

// Последняя активность: свежая отметка в памяти или сохранённая в базе.
export function lastSeenOf(userId: string, stored: number): number {
  return Math.max(stored, ephemeral.seen.get(userId) ?? 0);
}

export function markTyping(chatId: string, userId: string, until: number, kind: TypingKind = "text"): void {
  const now = Date.now();
  let chat = ephemeral.typing.get(chatId);
  if (!chat) {
    chat = new Map();
    ephemeral.typing.set(chatId, chat);
  }
  if (until <= now) chat.delete(userId);
  else chat.set(userId, { until, kind });
  // Заодно подчищаем истёкшие метки во всех чатах.
  for (const [id, users] of ephemeral.typing) {
    for (const [user, mark] of users) if (mark.until <= now) users.delete(user);
    if (users.size === 0) ephemeral.typing.delete(id);
  }
  signalChange();
}

// Кто сейчас печатает в чате (userId), без истёкших меток.
export function typingIn(chatId: string): string[] {
  return typingActivityIn(chatId).map((t) => t.userId);
}

// То же с видом действия: текст, голосовое, кружок.
export function typingActivityIn(chatId: string): { userId: string; kind: TypingKind }[] {
  const now = Date.now();
  const chat = ephemeral.typing.get(chatId);
  if (!chat) return [];
  return [...chat].filter(([, mark]) => mark.until > now).map(([userId, mark]) => ({ userId, kind: mark.kind }));
}

export function clearTyping(chatId: string, userId: string): void {
  ephemeral.typing.get(chatId)?.delete(userId);
}
