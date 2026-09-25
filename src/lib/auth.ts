import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { loadDb, markSeen, saveDb, transaction, type User } from "./db";
import {
  isAvatarColor,
  isAvatarDataUrl,
  isAvatarEmoji,
  isAvatarGradientIndex,
  MAX_BIO_LENGTH,
} from "./palette";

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

export async function getUserByUsername(username: string): Promise<User | null> {
  const normalized = username.trim().toLowerCase();
  const db = await loadDb();
  return db.users.find((u) => u.username === normalized) ?? null;
}

export const setUserUsername = transaction(async function setUserUsername(
  userId: string,
  username: string,
): Promise<{ ok: true; user: User } | { ok: false; reason: string }> {
  const normalized = username.trim().toLowerCase();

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
  await saveDb(db);
  return { ok: true };
});

export async function isUsernameAvailable(username: string): Promise<boolean> {
  const normalized = username.trim().toLowerCase();
  if (!USERNAME_PATTERN.test(normalized) || RESERVED_USERNAMES.has(normalized)) {
    return false;
  }
  const db = await loadDb();
  return !db.users.some((u) => u.username === normalized);
}

export { SESSION_COOKIE, SESSION_TTL_MS, USERNAME_PATTERN };
export type { User };
