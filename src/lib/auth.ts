import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { idList, markSeen, stmt, write, type Session, type User } from "./db";
import {
  isAvatarColor,
  isAvatarDataUrl,
  isAvatarEmoji,
  isAvatarGradientIndex,
  MAX_BIO_LENGTH,
} from "./palette";
import { cleanName, MAX_NAME_LENGTH, normalizePhone } from "./phone";
import { channelUsernameTaken, releaseOwnedChannel } from "./channels";
import { DEFAULT_LANG, UNKNOWN_DEVICE, type Lang } from "./i18n";
import { clientIp } from "./rate-limit";
import { deleteChat, dropOrphanMedia, mapSession, userByEmail, userById, userByUsername } from "./rows";

const scrypt = (password: string, salt: string, keylen: number) =>
  new Promise<Buffer>((resolve, reject) =>
    scryptCb(password, salt, keylen, (err, derivedKey) =>
      err ? reject(err) : resolve(derivedKey),
    ),
  );

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 дней

const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;
const RESERVED_USERNAMES = new Set(["admin", "support", "moderator", "kilin", "system", "botfather"]);

// Имена на «bot» принадлежат ботам (их заводит BotFather): человеку такой логин не выдаём.
// Свой прежний логин на «bot» у старого аккаунта остаётся.
const isBotStyleName = (username: string) => username.endsWith("bot");

async function hashPassword(password: string, salt: string): Promise<string> {
  const derived = await scrypt(password, salt, 32);
  return derived.toString("hex");
}

export async function createUser(email: string, password: string): Promise<User | null> {
  const normalized = email.trim().toLowerCase();
  if (userByEmail(normalized)) return null;

  // scrypt — до транзакции: внутри write() не бывает await.
  const salt = randomBytes(16).toString("hex");
  const passwordHash = await hashPassword(password, salt);
  const id = randomBytes(12).toString("hex");
  const now = Date.now();
  const created = write(() => {
    const result = stmt(`
      INSERT OR IGNORE INTO users (id, email, password_hash, salt, created_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(id, normalized, passwordHash, salt, now, now);
    return result.changes > 0;
  });
  // Пока считали scrypt, эту почту успели занять.
  return created ? userById(id) : null;
}

export async function verifyUser(email: string, password: string): Promise<User | null> {
  const user = userByEmail(email.trim().toLowerCase());
  if (!user) return null;

  const candidate = Buffer.from(await hashPassword(password, user.salt), "hex");
  const expected = Buffer.from(user.passwordHash, "hex");
  if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) {
    return null;
  }
  return user;
}

/* ----- Сеансы (устройства) ----- */

// Откуда вошли: заголовки приложения и адрес. Сохраняются в сессии.
export type SessionInfo = Pick<Session, "device" | "system" | "app" | "ip">;

// Публичный id сеанса — производный от токена: сам токен наружу не отдаём,
// а хранить отдельный id не нужно (старые сессии получают его сразу).
export function sessionId(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 16);
}

function headerText(request: Request, name: string): string | undefined {
  const raw = request.headers.get(name);
  if (!raw) return undefined;
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 60);
  return clean || undefined;
}

export function sessionInfoFromRequest(request: Request): SessionInfo {
  const ip = clientIp(request);
  return {
    device: headerText(request, "x-kilin-device"),
    system: headerText(request, "x-kilin-system"),
    app: headerText(request, "x-kilin-app"),
    ip: ip === "unknown" ? undefined : ip.slice(0, 45),
  };
}

// Сеансы и их push-токены: токены, зарегистрированные с этих сеансов, уходят вместе с ними.
function dropSessions(tokens: string[]): void {
  if (tokens.length === 0) return;
  stmt("DELETE FROM apns_tokens WHERE session_id IN (SELECT value FROM json_each(?))").run(idList(tokens.map(sessionId)));
  stmt("DELETE FROM sessions WHERE token IN (SELECT value FROM json_each(?))").run(idList(tokens));
}

export async function createSession(userId: string, info: SessionInfo = {}): Promise<string> {
  const token = randomBytes(32).toString("hex");
  const now = Date.now();
  write(() => {
    stmt("INSERT INTO sessions (token, user_id, created_at, device, system, app, ip) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      token,
      userId,
      now,
      info.device ?? null,
      info.system ?? null,
      info.app ?? null,
      info.ip ?? null,
    );
    // Истёкшие сеансы подчищаем вместе с их push-токенами.
    const expired = (stmt("SELECT token FROM sessions WHERE created_at <= ?").all(now - SESSION_TTL_MS) as { token: string }[]).map(
      (r) => r.token,
    );
    dropSessions(expired);
  });
  return token;
}

export async function destroySession(token: string): Promise<void> {
  write(() => dropSessions([token]));
}

// Приложение обновилось или сессия старая, без сведений об устройстве, —
// дописываем. Пишем только при изменении, то есть редко.
function updateSessionInfo(token: string, info: SessionInfo): void {
  stmt(`
    UPDATE sessions SET device = COALESCE(?, device), system = COALESCE(?, system),
      app = COALESCE(?, app), ip = COALESCE(?, ip)
    WHERE token = ?`).run(info.device ?? null, info.system ?? null, info.app ?? null, info.ip ?? null, token);
}

function infoChanged(session: Session, info: SessionInfo): boolean {
  return (
    (info.device !== undefined && info.device !== session.device) ||
    (info.system !== undefined && info.system !== session.system) ||
    (info.app !== undefined && info.app !== session.app)
  );
}

// Последняя активность сеанса — как «был в сети»: в памяти процесса,
// с отметкой не чаще раза в минуту.
const ACTIVITY_THROTTLE_MS = 60 * 1000;
const activityStore = globalThis as typeof globalThis & {
  __kilinSessionSeen?: Map<string, number>;
};
const sessionSeen: Map<string, number> = (activityStore.__kilinSessionSeen ??= new Map());

function markSessionActive(id: string): void {
  const now = Date.now();
  if (now - (sessionSeen.get(id) ?? 0) < ACTIVITY_THROTTLE_MS) return;
  sessionSeen.set(id, now);
}

export type SessionView = {
  id: string;
  device: string | null;
  system: string | null;
  app: string | null;
  ip: string | null;
  createdAt: number;
  lastActiveAt: number;
  current: boolean;
};

// Все действующие сеансы пользователя: текущий первым, остальные — по активности.
export async function listSessions(userId: string, currentToken: string): Promise<SessionView[]> {
  const rows = stmt("SELECT * FROM sessions WHERE user_id = ? AND created_at > ?").all(
    userId,
    Date.now() - SESSION_TTL_MS,
  ) as Parameters<typeof mapSession>[0][];
  return rows
    .map(mapSession)
    .map((s) => {
      const id = sessionId(s.token);
      return {
        id,
        device: s.device ?? null,
        system: s.system ?? null,
        app: s.app ?? null,
        ip: s.ip ?? null,
        createdAt: s.createdAt,
        lastActiveAt: Math.max(s.createdAt, sessionSeen.get(id) ?? 0),
        current: s.token === currentToken,
      };
    })
    .sort((a, b) => Number(b.current) - Number(a.current) || b.lastActiveAt - a.lastActiveAt);
}

// Как в Telegram: только что вошедшее устройство не может выгнать остальные —
// иначе укравший пароль сразу отключил бы владельца.
export const FRESH_SESSION_MS = 24 * 60 * 60 * 1000;

export function isFreshSession(session: Session): boolean {
  return Date.now() - session.createdAt < FRESH_SESSION_MS;
}

// Как назвать сеанс в «Системных уведомлениях».
export function sessionLabel(session: Pick<Session, "device" | "system">, lang: Lang = DEFAULT_LANG): string {
  return [session.device, session.system].filter(Boolean).join(", ") || UNKNOWN_DEVICE[lang];
}

function sessionsOf(userId: string): Session[] {
  return (stmt("SELECT * FROM sessions WHERE user_id = ?").all(userId) as Parameters<typeof mapSession>[0][]).map(mapSession);
}

// Завершить один сеанс по id (свой текущий — тоже можно, это выход).
// Возвращает завершённый сеанс или null, если такого нет.
export async function terminateSession(userId: string, id: string): Promise<Session | null> {
  return write(() => {
    const target = sessionsOf(userId).find((s) => sessionId(s.token) === id);
    if (!target) return null;
    dropSessions([target.token]);
    return target;
  });
}

// Завершить все сеансы, кроме текущего. Возвращает завершённые.
export async function terminateOtherSessions(userId: string, currentToken: string): Promise<Session[]> {
  return write(() => {
    const others = sessionsOf(userId).filter((s) => s.token !== currentToken);
    dropSessions(others.map((s) => s.token));
    return others;
  });
}

function sessionByToken(token: string): Session | null {
  const row = stmt("SELECT * FROM sessions WHERE token = ?").get(token) as Parameters<typeof mapSession>[0] | undefined;
  return row ? mapSession(row) : null;
}

export async function getUserBySessionToken(token: string | undefined): Promise<User | null> {
  if (!token) return null;
  const session = sessionByToken(token);
  if (!session || Date.now() - session.createdAt >= SESSION_TTL_MS) return null;
  return userById(session.userId);
}

function bearerToken(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (!auth?.toLowerCase().startsWith("bearer ")) return null;
  return auth.slice(7).trim() || null;
}

// Пользователь и сеанс из запроса: заголовок Authorization: Bearer <токен>.
// Заодно отмечает активность сеанса и обновляет сведения об устройстве.
export async function authenticate(request: Request): Promise<{ user: User; session: Session } | null> {
  const token = bearerToken(request);
  if (!token) return null;
  const session = sessionByToken(token);
  if (!session || Date.now() - session.createdAt >= SESSION_TTL_MS) return null;
  const user = userById(session.userId);
  if (!user) return null;

  markSessionActive(sessionId(token));
  const info = sessionInfoFromRequest(request);
  if (infoChanged(session, info)) {
    try {
      updateSessionInfo(token, info);
    } catch {
      // Сведения об устройстве не важнее самого запроса.
    }
  }
  return { user, session };
}

export async function getUserFromRequest(request: Request): Promise<User | null> {
  return (await authenticate(request))?.user ?? null;
}

// «Был в сети»: в памяти, в базу — не чаще раза в минуту (db.ts).
export async function touchLastSeen(userId: string): Promise<void> {
  markSeen(userId);
}

type Verdict = { ok: true } | { ok: false; reason: string };
type ProfilePatch = Partial<Pick<User, "firstName" | "lastName" | "phone" | "bio" | "avatar" | "emoji" | "color" | "gradient">>;

// Обновление профиля. Не переданные поля остаются прежними. Сначала всё
// проверяется, потом пишется одним запросом — частичных изменений не бывает.
export async function updateProfile(
  userId: string,
  patch: {
    firstName?: string;
    lastName?: string;
    phone?: string | null;
    bio?: string;
    avatar?: string | null;
    emoji?: string | null;
    color?: string | null;
    gradient?: number | null;
  },
): Promise<{ ok: true; user: User } | { ok: false; reason: string }> {
  const user = userById(userId);
  if (!user) return { ok: false, reason: "Сессия недействительна" };
  const changes: ProfilePatch = {};

  const names = checkNames(patch, changes);
  if (!names.ok) return names;
  const phone = checkPhone(userId, patch.phone, changes);
  if (!phone.ok) return phone;

  if (patch.bio !== undefined) {
    if (patch.bio.length > MAX_BIO_LENGTH) {
      return { ok: false, reason: `Описание — не длиннее ${MAX_BIO_LENGTH} символов` };
    }
    changes.bio = patch.bio.trim();
  }
  if (patch.avatar !== undefined) {
    if (patch.avatar !== null && !isAvatarDataUrl(patch.avatar)) {
      return { ok: false, reason: "Файл аватарки слишком большой или не картинка" };
    }
    changes.avatar = patch.avatar;
  }
  if (patch.emoji !== undefined) {
    if (patch.emoji !== null && !isAvatarEmoji(patch.emoji)) {
      return { ok: false, reason: "Такой смайлик нельзя поставить" };
    }
    changes.emoji = patch.emoji;
  }
  if (patch.color !== undefined) {
    if (patch.color !== null && !isAvatarColor(patch.color)) {
      return { ok: false, reason: "Неизвестный цвет" };
    }
    changes.color = patch.color;
  }
  if (patch.gradient !== undefined) {
    if (patch.gradient !== null && !isAvatarGradientIndex(patch.gradient)) {
      return { ok: false, reason: "Неизвестный градиент" };
    }
    changes.gradient = patch.gradient;
  }

  write(() => applyProfile(userId, changes));
  return { ok: true, user: userById(userId) ?? { ...user, ...changes } };
}

const PROFILE_COLUMNS: Record<keyof ProfilePatch, string> = {
  firstName: "first_name",
  lastName: "last_name",
  phone: "phone",
  bio: "bio",
  avatar: "avatar",
  emoji: "emoji",
  color: "color",
  gradient: "gradient",
};

function applyProfile(userId: string, changes: ProfilePatch & { username?: string }): void {
  const keys = Object.keys(changes) as (keyof ProfilePatch | "username")[];
  if (keys.length === 0) return;
  const columns = keys.map((key) => `${key === "username" ? "username" : PROFILE_COLUMNS[key]} = ?`).join(", ");
  stmt(`UPDATE users SET ${columns} WHERE id = ?`).run(...keys.map((key) => changes[key] ?? null), userId);
}

// Пользователю пора пройти шаг «Как вас зовут»: нет логина или имени.
// Старые аккаунты без имени проходят его один раз после входа.
export function needsSetup(user: User): boolean {
  return user.username === null || !user.firstName;
}

function checkNames(patch: { firstName?: string; lastName?: string }, changes: ProfilePatch): Verdict {
  if (patch.firstName !== undefined) {
    const first = cleanName(String(patch.firstName));
    if (!first) return { ok: false, reason: "Введите имя" };
    if (first.length > MAX_NAME_LENGTH) {
      return { ok: false, reason: `Имя — не длиннее ${MAX_NAME_LENGTH} символов` };
    }
    changes.firstName = first;
  }
  if (patch.lastName !== undefined) {
    const last = cleanName(String(patch.lastName ?? ""));
    if (last.length > MAX_NAME_LENGTH) {
      return { ok: false, reason: `Фамилия — не длиннее ${MAX_NAME_LENGTH} символов` };
    }
    changes.lastName = last;
  }
  return { ok: true };
}

// Номер: null или "" — убрать, иначе России, Украины или Беларуси
// и не занятый другим аккаунтом.
function checkPhone(userId: string, phone: string | null | undefined, changes: ProfilePatch): Verdict {
  if (phone === undefined) return { ok: true };
  if (phone === null || String(phone).trim() === "") {
    changes.phone = null;
    return { ok: true };
  }
  const normalized = normalizePhone(String(phone));
  if (!normalized) {
    return { ok: false, reason: "Номер не подходит: нужен российский, украинский или белорусский" };
  }
  if (stmt("SELECT 1 FROM users WHERE phone = ? AND id <> ?").get(normalized, userId)) {
    return { ok: false, reason: "Этот номер уже привязан к другому аккаунту" };
  }
  changes.phone = normalized;
  return { ok: true };
}

export async function getUserByUsername(username: string): Promise<User | null> {
  return userByUsername(username.trim().toLowerCase());
}

// Шаг регистрации «Как вас зовут»: логин, имя (обязательно), фамилия
// и номер (по желанию). Имя можно не передавать — так делают старые
// клиенты, которые знают только логин.
export async function setUserIdentity(
  userId: string,
  identity: { username: string; firstName?: string; lastName?: string; phone?: string | null },
): Promise<{ ok: true; user: User } | { ok: false; reason: string }> {
  const normalized = identity.username.trim().toLowerCase().replace(/^@/, "");

  if (!USERNAME_PATTERN.test(normalized)) {
    return { ok: false, reason: "3–20 символов: латиница, цифры и _" };
  }
  if (RESERVED_USERNAMES.has(normalized)) {
    return { ok: false, reason: "Это имя занято" };
  }
  if (isBotStyleName(normalized) && userById(userId)?.username !== normalized) {
    return { ok: false, reason: "Имена, оканчивающиеся на «bot», зарезервированы для ботов" };
  }

  const taken = stmt("SELECT 1 FROM users WHERE username = ? AND id <> ?").get(normalized, userId);
  if (taken || channelUsernameTaken(normalized)) return { ok: false, reason: "Это имя уже занято" };

  if (!userById(userId)) return { ok: false, reason: "Сессия недействительна" };

  const changes: ProfilePatch & { username?: string } = {};
  const names = checkNames(identity, changes);
  if (!names.ok) return names;
  const phone = checkPhone(userId, identity.phone, changes);
  if (!phone.ok) return phone;
  changes.username = normalized;

  write(() => applyProfile(userId, changes));
  const user = userById(userId);
  return user ? { ok: true, user } : { ok: false, reason: "Сессия недействительна" };
}

// Удаление аккаунта (App Store 5.1.1(v)): пароль подтверждает, что это
// владелец. Уходит всё личное: сессии, токены, личные чаты и сообщения;
// из групп пользователь выходит, права админа передаются дальше.
export async function deleteAccount(
  userId: string,
  password: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const user = userById(userId);
  if (!user) return { ok: false, reason: "Сессия недействительна" };
  if (!(await verifyUser(user.email, password))) {
    return { ok: false, reason: "Неверный пароль" };
  }
  removeAccount(userId);
  return { ok: true };
}

// Удаление аккаунта без проверки пароля: для deleteAccount и для
// самоудаления неактивных (privacy.ts, фоновая задача в instrumentation.ts).
export function removeAccount(userId: string): void {
  write(() => {
    // Боты владельца уходят вместе с ним: без хозяина их некому настраивать.
    const bots = stmt("SELECT user_id FROM bots WHERE owner_id = ?").all(userId) as { user_id: string }[];
    for (const bot of bots) removeAccountRows(bot.user_id);
    removeAccountRows(userId);
  });
}

// Все следы одного аккаунта; только внутри write().
function removeAccountRows(userId: string): void {
  const chats = stmt(
    "SELECT c.id, c.kind FROM chats c JOIN chat_members m ON m.chat_id = c.id WHERE m.user_id = ?",
  ).all(userId) as { id: string; kind: string }[];
  for (const chat of chats) {
    if (chat.kind === "channel") {
      const owner = stmt("SELECT created_by FROM chats WHERE id = ?").get(chat.id) as { created_by: string | null };
      // Подписчик просто выходит; владелец передаёт канал старшему админу (нет админов — канал удаляется).
      stmt("DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?").run(chat.id, userId);
      if (owner.created_by === userId) releaseOwnedChannel(chat.id, userId);
      continue;
    }
    if (chat.kind !== "group") {
      deleteChat(chat.id); // личные, «Избранное», «Системные уведомления»
      continue;
    }
    stmt("DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?").run(chat.id, userId);
    const left = stmt("SELECT COUNT(*) AS n, SUM(admin) AS admins FROM chat_members WHERE chat_id = ?").get(chat.id) as {
      n: number;
      admins: number | null;
    };
    if (left.n === 0) deleteChat(chat.id);
    else if (!left.admins) {
      stmt(
        "UPDATE chat_members SET admin = 1 WHERE rowid = (SELECT rowid FROM chat_members WHERE chat_id = ? ORDER BY rowid LIMIT 1)",
      ).run(chat.id);
    }
  }
  // Его сообщения в группах, реакции и отложенные.
  const media = (
    stmt("SELECT media_id FROM messages WHERE sender_id = ? AND media_id IS NOT NULL").all(userId) as { media_id: string }[]
  ).map((r) => r.media_id);
  stmt(`
    UPDATE messages SET reply_to = NULL
    WHERE reply_to IN (SELECT id FROM messages WHERE sender_id = ?)`).run(userId);
  stmt("DELETE FROM messages WHERE sender_id = ?").run(userId);
  stmt("DELETE FROM reactions WHERE user_id = ?").run(userId);
  stmt("DELETE FROM scheduled WHERE sender_id = ?").run(userId);
  // Сеансы, токены, настройки, блокировки и контакты уходят каскадом.
  stmt("DELETE FROM users WHERE id = ?").run(userId);
  dropOrphanMedia(media);
}

// Свободен ли логин. Свой собственный — свободен: старый аккаунт
// проходит шаг «Как вас зовут» с уже выбранным логином.
export async function isUsernameAvailable(username: string, selfId?: string): Promise<boolean> {
  const normalized = username.trim().toLowerCase();
  if (!USERNAME_PATTERN.test(normalized) || RESERVED_USERNAMES.has(normalized)) {
    return false;
  }
  if (isBotStyleName(normalized) && (selfId === undefined || userById(selfId)?.username !== normalized)) return false;
  return !stmt("SELECT 1 FROM users WHERE username = ? AND id <> ?").get(normalized, selfId ?? "") && !channelUsernameTaken(normalized);
}

export { SESSION_TTL_MS, USERNAME_PATTERN };
export type { User };
