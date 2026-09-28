import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import {
  loadDb,
  markSeen,
  redisCommand,
  redisEnabled,
  saveDb,
  transaction,
  type Db,
  type Session,
  type User,
} from "./db";
import {
  isAvatarColor,
  isAvatarDataUrl,
  isAvatarEmoji,
  isAvatarGradientIndex,
  MAX_BIO_LENGTH,
} from "./palette";
import { cleanName, MAX_NAME_LENGTH, normalizePhone } from "./phone";
import { clientIp } from "./rate-limit";

const scrypt = (password: string, salt: string, keylen: number) =>
  new Promise<Buffer>((resolve, reject) =>
    scryptCb(password, salt, keylen, (err, derivedKey) =>
      err ? reject(err) : resolve(derivedKey),
    ),
  );

const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 дней

const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;
const RESERVED_USERNAMES = new Set(["admin", "support", "moderator", "kilin"]);

async function hashPassword(password: string, salt: string): Promise<string> {
  const derived = await scrypt(password, salt, 32);
  return derived.toString("hex");
}

export const createUser = transaction(async function createUser(
  email: string,
  password: string,
): Promise<User | null> {
  const db = await loadDb();
  const normalized = email.trim().toLowerCase();
  if (db.users.some((u) => u.email === normalized)) return null;

  const salt = randomBytes(16).toString("hex");
  const user: User = {
    id: randomBytes(12).toString("hex"),
    email: normalized,
    salt,
    passwordHash: await hashPassword(password, salt),
    username: null,
    firstName: "",
    lastName: "",
    phone: null,
    createdAt: Date.now(),
    lastSeenAt: Date.now(),
    bio: "",
    avatar: null,
    emoji: null,
    color: null,
    gradient: null,
  };
  db.users.push(user);
  await saveDb(db);
  return user;
});

export async function verifyUser(
  email: string,
  password: string,
): Promise<User | null> {
  const db = await loadDb();
  const normalized = email.trim().toLowerCase();
  const user = db.users.find((u) => u.email === normalized);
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

export const createSession = transaction(async function createSession(
  userId: string,
  info: SessionInfo = {},
): Promise<string> {
  const db = await loadDb();
  const token = randomBytes(32).toString("hex");
  db.sessions.push({ token, userId, createdAt: Date.now(), ...info });
  // Подчищаем истёкшие сессии, чтобы файл не рос бесконечно.
  db.sessions = db.sessions.filter(
    (s) => Date.now() - s.createdAt < SESSION_TTL_MS,
  );
  await saveDb(db);
  return token;
});

// Токены push, зарегистрированные с этих сеансов, уходят вместе с ними.
function dropSessions(db: Db, tokens: Set<string>): void {
  const ids = new Set([...tokens].map(sessionId));
  db.sessions = db.sessions.filter((s) => !tokens.has(s.token));
  db.apnsTokens = (db.apnsTokens ?? []).filter((t) => !t.sessionId || !ids.has(t.sessionId));
}

export const destroySession = transaction(async function destroySession(token: string): Promise<void> {
  const db = await loadDb();
  dropSessions(db, new Set([token]));
  await saveDb(db);
});

// Приложение обновилось или сессия старая, без сведений об устройстве, —
// дописываем. Пишем только при изменении, то есть редко.
const updateSessionInfo = transaction(async function updateSessionInfo(
  token: string,
  info: SessionInfo,
): Promise<void> {
  const db = await loadDb();
  const session = db.sessions.find((s) => s.token === token);
  if (!session) return;
  session.device = info.device ?? session.device;
  session.system = info.system ?? session.system;
  session.app = info.app ?? session.app;
  session.ip = info.ip ?? session.ip;
  await saveDb(db);
});

function infoChanged(session: Session, info: SessionInfo): boolean {
  return (
    (info.device !== undefined && info.device !== session.device) ||
    (info.system !== undefined && info.system !== session.system) ||
    (info.app !== undefined && info.app !== session.app)
  );
}

// Последняя активность сеанса — как «был в сети»: мимо базы (Redis или
// память процесса), с отметкой не чаще раза в минуту на процесс.
const REDIS_SESSION_SEEN_KEY = "kilin:session-seen";
const ACTIVITY_THROTTLE_MS = 60 * 1000;
const activityStore = globalThis as typeof globalThis & {
  __kilinSessionSeen?: Map<string, number>;
};
const sessionSeen: Map<string, number> = (activityStore.__kilinSessionSeen ??= new Map());

async function markSessionActive(id: string): Promise<void> {
  const now = Date.now();
  if (now - (sessionSeen.get(id) ?? 0) < ACTIVITY_THROTTLE_MS) return;
  sessionSeen.set(id, now);
  if (redisEnabled) {
    await redisCommand(["HSET", REDIS_SESSION_SEEN_KEY, id, String(now)]).catch(() => {});
  }
}

async function sessionActivity(): Promise<Map<string, number>> {
  const result = new Map(sessionSeen);
  if (!redisEnabled) return result;
  try {
    const raw = await redisCommand(["HGETALL", REDIS_SESSION_SEEN_KEY]);
    if (Array.isArray(raw)) {
      for (let i = 0; i + 1 < raw.length; i += 2) {
        const at = Number(raw[i + 1]);
        const id = String(raw[i]);
        if (Number.isFinite(at) && at > (result.get(id) ?? 0)) result.set(id, at);
      }
    }
  } catch {
    // Redis недоступен — хватит отметок этого процесса.
  }
  return result;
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
  const db = await loadDb();
  const activity = await sessionActivity();
  const now = Date.now();
  return db.sessions
    .filter((s) => s.userId === userId && now - s.createdAt < SESSION_TTL_MS)
    .map((s) => {
      const id = sessionId(s.token);
      return {
        id,
        device: s.device ?? null,
        system: s.system ?? null,
        app: s.app ?? null,
        ip: s.ip ?? null,
        createdAt: s.createdAt,
        lastActiveAt: Math.max(s.createdAt, activity.get(id) ?? 0),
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
export function sessionLabel(session: Pick<Session, "device" | "system">): string {
  return [session.device, session.system].filter(Boolean).join(", ") || "неизвестное устройство";
}

// Завершить один сеанс по id (свой текущий — тоже можно, это выход).
// Возвращает завершённый сеанс или null, если такого нет.
export const terminateSession = transaction(async function terminateSession(
  userId: string,
  id: string,
): Promise<Session | null> {
  const db = await loadDb();
  const target = db.sessions.find((s) => s.userId === userId && sessionId(s.token) === id);
  if (!target) return null;
  dropSessions(db, new Set([target.token]));
  await saveDb(db);
  return target;
});

// Завершить все сеансы, кроме текущего. Возвращает завершённые.
export const terminateOtherSessions = transaction(async function terminateOtherSessions(
  userId: string,
  currentToken: string,
): Promise<Session[]> {
  const db = await loadDb();
  const others = db.sessions.filter((s) => s.userId === userId && s.token !== currentToken);
  if (others.length === 0) return [];
  dropSessions(db, new Set(others.map((s) => s.token)));
  await saveDb(db);
  return others;
});

export async function getUserBySessionToken(
  token: string | undefined,
): Promise<User | null> {
  if (!token) return null;
  const db = await loadDb();
  const session = db.sessions.find((s) => s.token === token);
  if (!session || Date.now() - session.createdAt >= SESSION_TTL_MS) return null;
  return db.users.find((u) => u.id === session.userId) ?? null;
}

function bearerToken(request: Request): string | null {
  const auth = request.headers.get("authorization");
  if (!auth?.toLowerCase().startsWith("bearer ")) return null;
  return auth.slice(7).trim() || null;
}

// Пользователь и сеанс из запроса: заголовок Authorization: Bearer <токен>.
// Заодно отмечает активность сеанса и обновляет сведения об устройстве.
export async function authenticate(
  request: Request,
): Promise<{ user: User; session: Session } | null> {
  const token = bearerToken(request);
  if (!token) return null;
  const db = await loadDb();
  const session = db.sessions.find((s) => s.token === token);
  if (!session || Date.now() - session.createdAt >= SESSION_TTL_MS) return null;
  const user = db.users.find((u) => u.id === session.userId);
  if (!user) return null;

  await markSessionActive(sessionId(token));
  const info = sessionInfoFromRequest(request);
  if (infoChanged(session, info)) {
    void updateSessionInfo(token, info).catch(() => {});
  }
  return { user, session };
}

export async function getUserFromRequest(request: Request): Promise<User | null> {
  return (await authenticate(request))?.user ?? null;
}

// «Был в сети» пишется мимо базы: это самая частая отметка (каждый опрос),
// и перезапись всего JSON ради неё затирала бы параллельные изменения.
export async function touchLastSeen(userId: string): Promise<void> {
  await markSeen(userId);
}

// Обновление профиля. Не переданные поля остаются прежними.
export const updateProfile = transaction(async function updateProfile(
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
  const db = await loadDb();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return { ok: false, reason: "Сессия недействительна" };

  const names = applyNames(user, patch);
  if (!names.ok) return names;
  const phone = applyPhone(db, user, patch.phone);
  if (!phone.ok) return phone;

  if (patch.bio !== undefined) {
    if (patch.bio.length > MAX_BIO_LENGTH) {
      return { ok: false, reason: `Описание — не длиннее ${MAX_BIO_LENGTH} символов` };
    }
    user.bio = patch.bio.trim();
  }
  if (patch.avatar !== undefined) {
    if (patch.avatar !== null && !isAvatarDataUrl(patch.avatar)) {
      return { ok: false, reason: "Файл аватарки слишком большой или не картинка" };
    }
    user.avatar = patch.avatar;
  }
  if (patch.emoji !== undefined) {
    if (patch.emoji !== null && !isAvatarEmoji(patch.emoji)) {
      return { ok: false, reason: "Такой смайлик нельзя поставить" };
    }
    user.emoji = patch.emoji;
  }
  if (patch.color !== undefined) {
    if (patch.color !== null && !isAvatarColor(patch.color)) {
      return { ok: false, reason: "Неизвестный цвет" };
    }
    user.color = patch.color;
  }
  if (patch.gradient !== undefined) {
    if (patch.gradient !== null && !isAvatarGradientIndex(patch.gradient)) {
      return { ok: false, reason: "Неизвестный градиент" };
    }
    user.gradient = patch.gradient;
  }

  await saveDb(db);
  return { ok: true, user };
});

// Пользователю пора пройти шаг «Как вас зовут»: нет логина или имени.
// Старые аккаунты без имени проходят его один раз после входа.
export function needsSetup(user: User): boolean {
  return user.username === null || !user.firstName;
}

type Verdict = { ok: true } | { ok: false; reason: string };

function applyNames(user: User, patch: { firstName?: string; lastName?: string }): Verdict {
  if (patch.firstName !== undefined) {
    const first = cleanName(String(patch.firstName));
    if (!first) return { ok: false, reason: "Введите имя" };
    if (first.length > MAX_NAME_LENGTH) {
      return { ok: false, reason: `Имя — не длиннее ${MAX_NAME_LENGTH} символов` };
    }
    user.firstName = first;
  }
  if (patch.lastName !== undefined) {
    const last = cleanName(String(patch.lastName ?? ""));
    if (last.length > MAX_NAME_LENGTH) {
      return { ok: false, reason: `Фамилия — не длиннее ${MAX_NAME_LENGTH} символов` };
    }
    user.lastName = last;
  }
  return { ok: true };
}

// Номер: null или "" — убрать, иначе России, Украины или Беларуси
// и не занятый другим аккаунтом.
function applyPhone(db: Db, user: User, phone: string | null | undefined): Verdict {
  if (phone === undefined) return { ok: true };
  if (phone === null || String(phone).trim() === "") {
    user.phone = null;
    return { ok: true };
  }
  const normalized = normalizePhone(String(phone));
  if (!normalized) {
    return { ok: false, reason: "Номер не подходит: нужен российский, украинский или белорусский" };
  }
  if (db.users.some((u) => u.phone === normalized && u.id !== user.id)) {
    return { ok: false, reason: "Этот номер уже привязан к другому аккаунту" };
  }
  user.phone = normalized;
  return { ok: true };
}

export async function getUserByUsername(username: string): Promise<User | null> {
  const normalized = username.trim().toLowerCase();
  const db = await loadDb();
  return db.users.find((u) => u.username === normalized) ?? null;
}

// Шаг регистрации «Как вас зовут»: логин, имя (обязательно), фамилия
// и номер (по желанию). Имя можно не передавать — так делают старые
// клиенты, которые знают только логин.
export const setUserIdentity = transaction(async function setUserIdentity(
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

  const db = await loadDb();
  if (db.users.some((u) => u.username === normalized && u.id !== userId)) {
    return { ok: false, reason: "Это имя уже занято" };
  }

  const user = db.users.find((u) => u.id === userId);
  if (!user) return { ok: false, reason: "Сессия недействительна" };

  const names = applyNames(user, identity);
  if (!names.ok) return names;
  const phone = applyPhone(db, user, identity.phone);
  if (!phone.ok) return phone;

  user.username = normalized;
  await saveDb(db);
  return { ok: true, user };
});

// Удаление аккаунта (App Store 5.1.1(v)): пароль подтверждает, что это
// владелец. Уходит всё личное: сессии, подписки, личные чаты и сообщения;
// из групп пользователь выходит, права админа передаются дальше.
export const deleteAccount = transaction(async function deleteAccount(
  userId: string,
  password: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const db = await loadDb();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return { ok: false, reason: "Сессия недействительна" };
  if (!(await verifyUser(user.email, password))) {
    return { ok: false, reason: "Неверный пароль" };
  }

  const removedChats = new Set<string>();
  for (const chat of db.chats) {
    if (!chat.members.includes(userId)) continue;
    if (chat.kind !== "group") {
      removedChats.add(chat.id); // личные и «Избранное»
      continue;
    }
    chat.members = chat.members.filter((id) => id !== userId);
    chat.adminIds = (chat.adminIds ?? []).filter((id) => id !== userId);
    chat.mutedBy = (chat.mutedBy ?? []).filter((id) => id !== userId);
    if (chat.members.length === 0) removedChats.add(chat.id);
    else if (chat.adminIds.length === 0) chat.adminIds = [chat.members[0]];
  }

  db.chats = db.chats.filter((c) => !removedChats.has(c.id));
  db.messages = db.messages
    .filter((m) => !removedChats.has(m.chatId) && m.senderId !== userId)
    .map((m) => ({
      ...m,
      readBy: m.readBy.filter((id) => id !== userId),
      reactions: m.reactions.filter((r) => r.userId !== userId),
    }));
  db.users = db.users.filter((u) => u.id !== userId);
  db.sessions = db.sessions.filter((s) => s.userId !== userId);
  db.pushSubscriptions = (db.pushSubscriptions ?? []).filter((r) => r.userId !== userId);
  db.apnsTokens = (db.apnsTokens ?? []).filter((t) => t.userId !== userId);
  db.blocks = (db.blocks ?? []).filter((r) => r.userId !== userId && r.blockedId !== userId);
  db.scheduled = (db.scheduled ?? []).filter(
    (m) => m.senderId !== userId && !removedChats.has(m.chatId),
  );
  db.userPrefs = (db.userPrefs ?? []).filter((p) => p.userId !== userId);
  db.contacts = (db.contacts ?? []).filter((c) => c.userId !== userId && c.contactId !== userId);
  await saveDb(db);
  return { ok: true };
});

// Свободен ли логин. Свой собственный — свободен: старый аккаунт
// проходит шаг «Как вас зовут» с уже выбранным логином.
export async function isUsernameAvailable(username: string, selfId?: string): Promise<boolean> {
  const normalized = username.trim().toLowerCase();
  if (!USERNAME_PATTERN.test(normalized) || RESERVED_USERNAMES.has(normalized)) {
    return false;
  }
  const db = await loadDb();
  return !db.users.some((u) => u.username === normalized && u.id !== selfId);
}

export { SESSION_TTL_MS, USERNAME_PATTERN };
export type { User };
