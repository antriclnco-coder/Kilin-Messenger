import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/*
  Хранилище базы.

  На Vercel у serverless-функций нет постоянного диска, поэтому там база
  живёт в Upstash Redis (REST API, токены в переменных окружения
  UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN). Локально — файл
  .data/db.json, как и раньше: токенов нет, фолбэк прозрачен для кода.
*/

const DATA_DIR = path.join(process.cwd(), ".data");
const DB_FILE = path.join(DATA_DIR, "db.json");
const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const REDIS_KEY = "kilin:db";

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
  createdAt: number;
  lastSeenAt: number; // время последней активности; 0 — до появления поля
  bio: string;
  avatar: string | null; // data-URL картинки или null (показываем смайлик/инициалы)
  emoji: string | null; // смайлик-аватар
  color: string | null; // цвет фона аватарки из палитры
  gradient: number | null; // индекс готового градиента фона
};

export type Session = { token: string; userId: string; createdAt: number };

export type Chat = {
  id: string;
  kind?: "dm" | "group"; // старые записи без kind — личные чаты
  members: string[]; // userId участников личного чата (пара)
  // ---- только для групп ----
  title?: string; // название группы
  avatar?: string | null; // фото группы (data-URL)
  emoji?: string | null; // смайлик-аватар группы
  color?: string | null; // цвет фона аватарки из палитры
  gradient?: number | null; // индекс готового градиента
  adminIds?: string[]; // userId админов
  createdBy?: string;
  createdAt?: number;
  mutedBy?: string[]; // userId тех, кто выключил уведомления этого чата
  typing?: { userId: string; until: number }[]; // кто печатает и до какого момента
};

export type Attachment = {
  kind: "image" | "video" | "audio";
  dataUrl: string;
  name: string;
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
};

export type PushSubscriptionRecord = {
  userId: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  createdAt: number;
};

export type Db = {
  users: User[];
  sessions: Session[];
  chats: Chat[];
  messages: Message[];
  pushSubscriptions?: PushSubscriptionRecord[];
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
      typing: (c.typing ?? []).filter((t) => t.until > Date.now()),
    }));
  const chatIds = new Set(chats.map((c) => c.id));
  const messages = (parsed.messages ?? [])
    .filter((m) => chatIds.has(m.chatId))
    .map((m) => ({ ...m, reactions: m.reactions ?? [] }));
  const users = (parsed.users ?? []).map((u) => ({
    ...u,
    lastSeenAt: u.lastSeenAt ?? 0,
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
  };
}

// REST-команды Upstash: простые GET/SET по HTTPS, без клиента.

export async function loadDb(): Promise<Db> {
  if (useRedis) {
    try {
      const raw = (await redisCommand(["GET", REDIS_KEY])) as string | null;
      return normalize(raw ? (JSON.parse(raw) as Partial<Db>) : {});
    } catch {
      // Redis недоступен — отдаём пустую базу, чтобы роут не падал.
      return normalize({});
    }
  }

  await mkdir(DATA_DIR, { recursive: true });
  try {
    const raw = await readFile(DB_FILE, "utf8");
    return normalize(JSON.parse(raw) as Partial<Db>);
  } catch {
    return normalize({});
  }
}

export async function saveDb(db: Db): Promise<void> {
  if (useRedis) {
    // SETNX-замок не гарантирует атомарность read-modify-write, но гонки
    // возможны только при одновременной записи двух пользователей — для
    // мессенджера на пару человек это приемлемая цена простоты.
    await redisCommand(["SET", REDIS_KEY, JSON.stringify(db)]);
    return;
  }

  await mkdir(DATA_DIR, { recursive: true });
  const tmp = DB_FILE + ".tmp";
  await writeFile(tmp, JSON.stringify(db, null, 2));
  await rename(tmp, DB_FILE);
}
