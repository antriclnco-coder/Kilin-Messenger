import { loadDb, saveDb, transaction, type Db, type User } from "./db";
import { isOnline } from "./chat-store";
import { fullName, normalizePhone } from "./phone";
import { SUPPORT_USER_ID } from "./support";

/*
  Контакты — личная записная книжка: я добавляю человека по логину или
  номеру телефона, он об этом не узнаёт.

  Номер телефона виден только тем, кого владелец номера сам добавил
  в контакты (как «Мои контакты» в настройках приватности Telegram).
*/

export type ContactView = {
  username: string;
  firstName: string;
  lastName: string;
  fullName: string | null; // «Имя Фамилия» или null, если имени ещё нет
  phone: string | null; // только если владелец номера добавил меня в контакты
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  online: boolean;
  lastSeenAt: number | null;
};

const MAX_CONTACTS = 1000;

export function isContact(db: Db, userId: string, contactId: string): boolean {
  return (db.contacts ?? []).some((c) => c.userId === userId && c.contactId === contactId);
}

// Номер владельца виден ему самому и тем, кого он добавил в контакты.
export function phoneVisibleTo(db: Db, owner: User, viewerId: string): string | null {
  if (!owner.phone) return null;
  if (owner.id === viewerId || isContact(db, owner.id, viewerId)) return owner.phone;
  return null;
}

export function displayFullName(user: Pick<User, "firstName" | "lastName">): string | null {
  return fullName(user.firstName, user.lastName) || null;
}

function contactView(db: Db, viewerId: string, user: User & { username: string }): ContactView {
  return {
    username: user.username,
    firstName: user.firstName,
    lastName: user.lastName,
    fullName: displayFullName(user),
    phone: phoneVisibleTo(db, user, viewerId),
    avatar: user.avatar,
    emoji: user.emoji,
    color: user.color,
    gradient: user.gradient,
    online: user.id === SUPPORT_USER_ID || isOnline(user.lastSeenAt),
    lastSeenAt: user.lastSeenAt || null,
  };
}

// Сначала по имени (или логину, если имени нет), без учёта регистра.
function sortKey(view: ContactView): string {
  return (view.fullName ?? view.username).toLocaleLowerCase("ru");
}

export async function listContacts(userId: string): Promise<ContactView[]> {
  const db = await loadDb();
  const userById = new Map(db.users.map((u) => [u.id, u]));
  return (db.contacts ?? [])
    .filter((c) => c.userId === userId)
    .map((c) => userById.get(c.contactId))
    .filter((u): u is User & { username: string } => !!u && typeof u.username === "string")
    .map((u) => contactView(db, userId, u))
    .sort((a, b) => sortKey(a).localeCompare(sortKey(b), "ru"));
}

// Добавить по логину или номеру. По номеру находятся только те, кто сам
// указал его в профиле.
export const addContact = transaction(async function addContact(
  userId: string,
  target: { username?: string; phone?: string },
): Promise<{ ok: true; contact: ContactView } | { ok: false; reason: string; status: number }> {
  const db = await loadDb();
  let user: User | undefined;
  if (target.phone !== undefined) {
    const phone = normalizePhone(target.phone);
    if (!phone) {
      return { ok: false, reason: "Номер не подходит: нужен российский, украинский или белорусский", status: 400 };
    }
    user = db.users.find((u) => u.phone === phone);
    if (!user) return { ok: false, reason: "С этим номером в Kilin никого нет", status: 404 };
  } else {
    const username = (target.username ?? "").trim().toLowerCase().replace(/^@/, "");
    user = db.users.find((u) => u.username === username);
    if (!user) return { ok: false, reason: "Пользователь не найден", status: 404 };
  }
  if (!user.username) return { ok: false, reason: "Пользователь не найден", status: 404 };
  if (user.id === userId) return { ok: false, reason: "Себя в контакты не добавить", status: 400 };

  const contacts = (db.contacts ??= []);
  if (!isContact(db, userId, user.id)) {
    if (contacts.filter((c) => c.userId === userId).length >= MAX_CONTACTS) {
      return { ok: false, reason: `Контактов может быть не больше ${MAX_CONTACTS}`, status: 400 };
    }
    contacts.push({ userId, contactId: user.id, createdAt: Date.now() });
    await saveDb(db);
  }
  return { ok: true, contact: contactView(db, userId, user as User & { username: string }) };
});

export const removeContact = transaction(async function removeContact(
  userId: string,
  username: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const db = await loadDb();
  const normalized = username.trim().toLowerCase().replace(/^@/, "");
  const user = db.users.find((u) => u.username === normalized);
  if (!user) return { ok: false, reason: "Пользователь не найден" };
  const before = (db.contacts ?? []).length;
  db.contacts = (db.contacts ?? []).filter((c) => !(c.userId === userId && c.contactId === user.id));
  if (db.contacts.length !== before) await saveDb(db);
  return { ok: true };
});

export type PublicProfile = {
  username: string;
  firstName: string;
  lastName: string;
  fullName: string | null;
  phone: string | null;
  bio: string;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  memberSince: number;
  online: boolean;
  lastSeenAt: number | null;
  isContact: boolean; // я добавил этого человека в контакты
};

// Профиль для экрана и попапа: номер — по правилу phoneVisibleTo.
export async function publicProfile(
  viewerId: string,
  username: string,
): Promise<{ own: boolean; profile: PublicProfile } | null> {
  const normalized = username.trim().toLowerCase();
  const db = await loadDb();
  const user = db.users.find((u) => u.username === normalized);
  if (!user) return null;
  return {
    own: user.id === viewerId,
    profile: {
      username: user.username ?? normalized,
      firstName: user.firstName,
      lastName: user.lastName,
      fullName: displayFullName(user),
      phone: phoneVisibleTo(db, user, viewerId),
      bio: user.bio,
      avatar: user.avatar,
      emoji: user.emoji,
      color: user.color,
      gradient: user.gradient,
      memberSince: user.createdAt,
      online: user.id === SUPPORT_USER_ID || isOnline(user.lastSeenAt),
      lastSeenAt: user.lastSeenAt || null,
      isContact: isContact(db, viewerId, user.id),
    },
  };
}
