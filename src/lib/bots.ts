import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { stmt, write, type User } from "./db";
import { quietly } from "./bot-updates";
import { channelUsernameTaken } from "./channels";
import { AVATAR_COLORS, isAvatarDataUrl, isAvatarEmoji } from "./palette";
import { cleanName, MAX_NAME_LENGTH } from "./phone";
import { userById, userByUsername } from "./rows";

/*
  Боты. Бот — запись users с is_bot = 1 (у неё нет пароля и сеансов, войти
  от её имени нельзя) плюс строка bots: владелец, хэш токена, описание и
  команды. Создаёт и настраивает ботов BotFather (botfather.ts), работают
  они через Bot API (bot-api.ts). Контракт — docs/bots.md.

  Токен — «<число>:<секрет>», как у Telegram: число — публичный номер бота,
  секрет — 32 случайных символа. В базе только SHA-256 секрета: утёкшая
  копия базы не даёт управлять ботами. Показывается один раз, при создании
  или выпуске нового (/revoke у BotFather).
*/

// Публичный адрес сервера: для ссылок в ответах BotFather и в документации.
export function publicBaseUrl(): string {
  return (process.env.KILIN_PUBLIC_URL ?? "https://13-143-134-118.sslip.io").replace(/\/$/, "");
}

export const MAX_BOTS_PER_USER = 20;
export const MAX_BOT_NAME = MAX_NAME_LENGTH;
export const MAX_BOT_DESCRIPTION = 512;
export const MAX_BOT_COMMANDS = 100;
export const BOT_USERNAME = /^[a-z0-9_]{5,20}$/;

export type BotCommand = { command: string; description: string };

// Команды BotFather — для подсказки «/» в чате с ним.
export const BOTFATHER_COMMANDS: BotCommand[] = [
  { command: "newbot", description: "Создать нового бота" },
  { command: "mybots", description: "Мои боты" },
  { command: "revoke", description: "Выпустить новый токен" },
  { command: "setname", description: "Сменить имя бота" },
  { command: "setdescription", description: "Сменить описание бота" },
  { command: "setcommands", description: "Задать команды бота" },
  { command: "setuserpic", description: "Сменить аватар бота" },
  { command: "setprivacy", description: "Режим приватности в группах" },
  { command: "deletebot", description: "Удалить бота" },
  { command: "cancel", description: "Отменить текущее действие" },
  { command: "help", description: "Справка" },
];

export type BotRecord = {
  userId: string;
  num: number;
  ownerId: string;
  description: string;
  commands: BotCommand[];
  readAllGroups: boolean;
  webhookUrl: string | null;
  webhookSecret: string | null;
  webhookError: string | null;
  webhookErrorAt: number | null;
  createdAt: number;
};

type BotRow = {
  user_id: string;
  num: number;
  owner_id: string;
  token_hash: string;
  description: string;
  commands: string;
  read_all_groups: number;
  webhook_url: string | null;
  webhook_secret: string | null;
  webhook_error: string | null;
  webhook_error_at: number | null;
  created_at: number;
};

function parseCommands(raw: string): BotCommand[] {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value)
      ? value.filter(
          (c): c is BotCommand => typeof c?.command === "string" && typeof c?.description === "string",
        )
      : [];
  } catch {
    return [];
  }
}

function mapBot(row: BotRow): BotRecord {
  return {
    userId: row.user_id,
    num: row.num,
    ownerId: row.owner_id,
    description: row.description,
    commands: parseCommands(row.commands),
    readAllGroups: row.read_all_groups === 1,
    webhookUrl: row.webhook_url,
    webhookSecret: row.webhook_secret,
    webhookError: row.webhook_error,
    webhookErrorAt: row.webhook_error_at,
    createdAt: row.created_at,
  };
}

export function botByUserId(userId: string): BotRecord | null {
  const row = stmt("SELECT * FROM bots WHERE user_id = ?").get(userId) as BotRow | undefined;
  return row ? mapBot(row) : null;
}

export function botByUsername(username: string): BotRecord | null {
  const user = userByUsername(username.trim().toLowerCase().replace(/^@/, ""));
  return user ? botByUserId(user.id) : null;
}

export function botsOf(ownerId: string): { bot: BotRecord; user: User }[] {
  const rows = stmt("SELECT * FROM bots WHERE owner_id = ? ORDER BY created_at, num").all(ownerId) as BotRow[];
  const result: { bot: BotRecord; user: User }[] = [];
  for (const row of rows) {
    const user = userById(row.user_id);
    if (user) result.push({ bot: mapBot(row), user });
  }
  return result;
}

/* ----- Токен ----- */

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function newSecret(): string {
  return randomBytes(24).toString("base64url"); // 32 символа
}

function tokenOf(num: number, secret: string): string {
  return `${num}:${secret}`;
}

// Токен из запроса → бот, или null. Сравнение хэшей за постоянное время.
export function verifyBotToken(token: string): { bot: BotRecord; user: User } | null {
  const match = /^(\d{6,12}):([A-Za-z0-9_-]{20,64})$/.exec(token);
  if (!match) return null;
  const row = stmt("SELECT * FROM bots WHERE num = ?").get(Number(match[1])) as BotRow | undefined;
  if (!row) return null;
  const given = Buffer.from(sha256(match[2]), "hex");
  const expected = Buffer.from(row.token_hash, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const user = userById(row.user_id);
  return user ? { bot: mapBot(row), user } : null;
}

/* ----- Создание и настройка ----- */

export type CreateBotResult = { ok: true; token: string; user: User; bot: BotRecord } | { ok: false; reason: string };

// Правила логина бота: латиница, цифры и «_», 5–20 знаков, оканчивается на «bot».
export function checkBotUsername(raw: string): { ok: true; username: string } | { ok: false; reason: string } {
  const username = raw.trim().toLowerCase().replace(/^@/, "");
  if (!username.endsWith("bot")) return { ok: false, reason: "Имя бота должно оканчиваться на «bot», например tender_helper_bot." };
  if (!BOT_USERNAME.test(username)) {
    return { ok: false, reason: "Имя бота — 5–20 символов: латиница, цифры и «_», например tender_helper_bot." };
  }
  return { ok: true, username };
}

export function checkBotName(raw: string): { ok: true; name: string } | { ok: false; reason: string } {
  const name = cleanName(raw);
  if (!name) return { ok: false, reason: "Имя не может быть пустым." };
  if ([...name].length > MAX_BOT_NAME) return { ok: false, reason: `Имя — не длиннее ${MAX_BOT_NAME} символов.` };
  return { ok: true, name };
}

export function createBot(ownerId: string, rawName: string, rawUsername: string): CreateBotResult {
  const name = checkBotName(rawName);
  if (!name.ok) return name;
  const login = checkBotUsername(rawUsername);
  if (!login.ok) return login;
  const { username } = login;

  const secret = newSecret();
  const now = Date.now();
  const id = randomBytes(12).toString("hex");
  const result = write(() => {
    const mine = (stmt("SELECT COUNT(*) AS n FROM bots WHERE owner_id = ?").get(ownerId) as { n: number }).n;
    if (mine >= MAX_BOTS_PER_USER) {
      return { ok: false as const, reason: `У вас уже ${MAX_BOTS_PER_USER} ботов — это предел. Удалите ненужного через /deletebot.` };
    }
    if (stmt("SELECT 1 FROM users WHERE username = ?").get(username) || channelUsernameTaken(username)) {
      return { ok: false as const, reason: "Это имя уже занято. Попробуйте другое." };
    }
    let num = 0;
    do {
      num = randomInt(1_000_000_000, 9_999_999_999);
    } while (stmt("SELECT 1 FROM bots WHERE num = ?").get(num));
    stmt(`
      INSERT INTO users (id, email, password_hash, salt, username, first_name, last_name, created_at, last_seen_at,
        bio, emoji, color, is_bot)
      VALUES (?, ?, '', '', ?, ?, '', ?, ?, '', '🤖', ?, 1)`).run(
      id,
      `bot-${num}@bots.kilin.local`,
      username,
      name.name,
      now,
      now,
      AVATAR_COLORS[num % AVATAR_COLORS.length],
    );
    stmt("INSERT INTO bots (user_id, num, owner_id, token_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(
      id,
      num,
      ownerId,
      sha256(secret),
      now,
    );
    return { ok: true as const, num };
  });
  if (!result.ok) return result;
  const user = userById(id);
  const bot = botByUserId(id);
  if (!user || !bot) return { ok: false, reason: "Не удалось создать бота." };
  return { ok: true, token: tokenOf(result.num, secret), user, bot };
}

// Новый токен: прежний перестаёт работать сразу.
export function regenerateToken(botUserId: string): string | null {
  const bot = botByUserId(botUserId);
  if (!bot) return null;
  const secret = newSecret();
  write(() => {
    stmt("UPDATE bots SET token_hash = ? WHERE user_id = ?").run(sha256(secret), botUserId);
  });
  return tokenOf(bot.num, secret);
}

export function setBotName(botUserId: string, raw: string): { ok: true } | { ok: false; reason: string } {
  const name = checkBotName(raw);
  if (!name.ok) return name;
  write(() => {
    stmt("UPDATE users SET first_name = ? WHERE id = ? AND is_bot = 1").run(name.name, botUserId);
  });
  return { ok: true };
}

export function setBotDescription(botUserId: string, raw: string): { ok: true } | { ok: false; reason: string } {
  const text = raw.trim();
  if ([...text].length > MAX_BOT_DESCRIPTION) {
    return { ok: false, reason: `Описание — не длиннее ${MAX_BOT_DESCRIPTION} символов.` };
  }
  write(() => {
    stmt("UPDATE bots SET description = ? WHERE user_id = ?").run(text, botUserId);
    // Короткая строка «о себе» в профиле — начало описания.
    stmt("UPDATE users SET bio = ? WHERE id = ?").run([...text].slice(0, 280).join(""), botUserId);
  });
  return { ok: true };
}

const COMMAND_NAME = /^[a-z][a-z0-9_]{0,31}$/;

export function checkCommands(list: unknown): { ok: true; commands: BotCommand[] } | { ok: false; reason: string } {
  if (!Array.isArray(list)) return { ok: false, reason: "commands — массив {command, description}." };
  if (list.length > MAX_BOT_COMMANDS) return { ok: false, reason: `Команд не больше ${MAX_BOT_COMMANDS}.` };
  const seen = new Set<string>();
  const commands: BotCommand[] = [];
  for (const item of list) {
    const command = typeof item?.command === "string" ? item.command.trim().replace(/^\//, "").toLowerCase() : "";
    const description = typeof item?.description === "string" ? item.description.trim() : "";
    if (!COMMAND_NAME.test(command)) {
      return { ok: false, reason: `Команда «${String(item?.command ?? "")}»: латиница, цифры и «_», начинается с буквы, до 32 знаков.` };
    }
    if (!description || [...description].length > 256) {
      return { ok: false, reason: `Команда /${command}: описание от 1 до 256 символов.` };
    }
    if (seen.has(command)) return { ok: false, reason: `Команда /${command} повторяется.` };
    seen.add(command);
    commands.push({ command, description });
  }
  return { ok: true, commands };
}

export function setBotCommands(botUserId: string, commands: BotCommand[]): void {
  write(() => {
    stmt("UPDATE bots SET commands = ? WHERE user_id = ?").run(JSON.stringify(commands), botUserId);
  });
}

export function setBotPrivacy(botUserId: string, readAllGroups: boolean): void {
  write(() => {
    stmt("UPDATE bots SET read_all_groups = ? WHERE user_id = ?").run(readAllGroups ? 1 : 0, botUserId);
  });
}

// Аватар бота: фото (data-URL до 300 КБ) или смайлик; null — вернуть 🤖.
export function setBotAvatar(botUserId: string, value: { photo: string } | { emoji: string } | null): { ok: true } | { ok: false; reason: string } {
  if (value && "photo" in value && !isAvatarDataUrl(value.photo)) {
    return { ok: false, reason: "Фото слишком большое (нужно до 300 КБ) или это не картинка." };
  }
  if (value && "emoji" in value && !isAvatarEmoji(value.emoji)) {
    return { ok: false, reason: "Пришлите один смайлик или фото." };
  }
  write(() => {
    const photo = value && "photo" in value ? value.photo : null;
    const emoji = value && "emoji" in value ? value.emoji : value ? null : "🤖";
    stmt("UPDATE users SET avatar = ?, emoji = ? WHERE id = ? AND is_bot = 1").run(photo, photo ? null : emoji, botUserId);
  });
  return { ok: true };
}

/* ----- Вебхук ----- */

export function setWebhookRecord(botUserId: string, url: string | null, secret: string | null): void {
  write(() => {
    stmt("UPDATE bots SET webhook_url = ?, webhook_secret = ?, webhook_error = NULL, webhook_error_at = NULL WHERE user_id = ?").run(
      url,
      secret,
      botUserId,
    );
  });
}

export function recordWebhookError(botUserId: string, message: string | null): void {
  quietly(() => {
    stmt("UPDATE bots SET webhook_error = ?, webhook_error_at = ? WHERE user_id = ?").run(
      message,
      message ? Date.now() : null,
      botUserId,
    );
  });
}

// Как показывать команды человеку: массив для профиля и информации о чате.
export function commandsOfBotUser(userId: string): BotCommand[] {
  return botByUserId(userId)?.commands ?? [];
}
