import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { loadDb, markSeen, saveDb, transaction, type Db, type User } from "./db";
import {
  isAvatarColor,
  isAvatarDataUrl,
  isAvatarEmoji,
  isAvatarGradientIndex,
  MAX_BIO_LENGTH,
} from "./palette";
import { cleanName, MAX_NAME_LENGTH, normalizePhone } from "./phone";

const scrypt = (password: string, salt: string, keylen: number) =>
  new Promise<Buffer>((resolve, reject) =>
    scryptCb(password, salt, keylen, (err, derivedKey) =>
      err ? reject(err) : resolve(derivedKey),
    ),
  );

const SESSION_COOKIE = "kilin_session";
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

export const createSession = transaction(async function createSession(userId: string): Promise<string> {
  const db = await loadDb();
  const token = randomBytes(32).toString("hex");
  db.sessions.push({ token, userId, createdAt: Date.now() });
  // Подчищаем истёкшие сессии, чтобы файл не рос бесконечно.
  db.sessions = db.sessions.filter(
    (s) => Date.now() - s.createdAt < SESSION_TTL_MS,
  );
  await saveDb(db);
  return token;
});

export const destroySession = transaction(async function destroySession(token: string): Promise<void> {
  const db = await loadDb();
  db.sessions = db.sessions.filter((s) => s.token !== token);
  await saveDb(db);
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

// Сессия из запроса: сперва Authorization: Bearer (нативное приложение,
// которое не шлёт cookie), затем стандартная cookie (веб-версия).
export async function getUserFromRequest(request: Request): Promise<User | null> {
  const auth = request.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) {
    const user = await getUserBySessionToken(auth.slice(7).trim());
    if (user) return user;
  }
  const cookieStore = await cookies();
  return getUserBySessionToken(cookieStore.get(SESSION_COOKIE)?.value);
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

export { SESSION_COOKIE, SESSION_TTL_MS, USERNAME_PATTERN };
export type { User };
