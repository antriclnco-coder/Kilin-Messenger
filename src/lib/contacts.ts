import { stmt, write, type User } from "./db";
import { BOTFATHER_ID } from "./bot-updates";
import { botByUserId, BOTFATHER_COMMANDS, type BotCommand } from "./bots";
import { presenceFor } from "./privacy";
import { fullName, normalizePhone } from "./phone";
import { normalizeUsername, userByPhone, userByUsername, usersByIds } from "./rows";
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
  lastSeenHidden: boolean; // человек скрыл время — «был(а) недавно»
};

const MAX_CONTACTS = 1000;

export function isContact(userId: string, contactId: string): boolean {
  return stmt("SELECT 1 FROM contacts WHERE user_id = ? AND contact_id = ?").get(userId, contactId) !== undefined;
}

// Номер владельца виден ему самому и тем, кого он добавил в контакты.
export function phoneVisibleTo(owner: User, viewerId: string): string | null {
  if (!owner.phone) return null;
  if (owner.id === viewerId || isContact(owner.id, viewerId)) return owner.phone;
  return null;
}

export function displayFullName(user: Pick<User, "firstName" | "lastName">): string | null {
  return fullName(user.firstName, user.lastName) || null;
}

function contactView(viewerId: string, user: User & { username: string }): ContactView {
  return {
    username: user.username,
    firstName: user.firstName,
    lastName: user.lastName,
    fullName: displayFullName(user),
    phone: phoneVisibleTo(user, viewerId),
    avatar: user.avatar,
    emoji: user.emoji,
    color: user.color,
    gradient: user.gradient,
    ...presenceFor(viewerId, user),
  };
}

// Сначала по имени (или логину, если имени нет), без учёта регистра.
function sortKey(view: ContactView): string {
  return (view.fullName ?? view.username).toLocaleLowerCase("ru");
}

export async function listContacts(userId: string): Promise<ContactView[]> {
  const ids = (stmt("SELECT contact_id FROM contacts WHERE user_id = ?").all(userId) as { contact_id: string }[]).map(
    (r) => r.contact_id,
  );
  const users = usersByIds(ids);
  return ids
    .map((id) => users.get(id))
    .filter((u): u is User & { username: string } => !!u && typeof u.username === "string")
    .map((u) => contactView(userId, u))
    .sort((a, b) => sortKey(a).localeCompare(sortKey(b), "ru"));
}

// Добавить по логину или номеру. По номеру находятся только те, кто сам
// указал его в профиле.
export async function addContact(
  userId: string,
  target: { username?: string; phone?: string },
): Promise<{ ok: true; contact: ContactView } | { ok: false; reason: string; status: number }> {
  let user: User | null;
  if (target.phone !== undefined) {
    const phone = normalizePhone(target.phone);
    if (!phone) {
      return { ok: false, reason: "Номер не подходит: нужен российский, украинский или белорусский", status: 400 };
    }
    user = userByPhone(phone);
    if (!user) return { ok: false, reason: "С этим номером в Kilin никого нет", status: 404 };
  } else {
    user = userByUsername(normalizeUsername(target.username ?? ""));
    if (!user) return { ok: false, reason: "Пользователь не найден", status: 404 };
  }
  if (!user.username) return { ok: false, reason: "Пользователь не найден", status: 404 };
  if (user.id === userId) return { ok: false, reason: "Себя в контакты не добавить", status: 400 };

  const found = user;
  const added = write(() => {
    if (isContact(userId, found.id)) return true;
    const count = (stmt("SELECT COUNT(*) AS n FROM contacts WHERE user_id = ?").get(userId) as { n: number }).n;
    if (count >= MAX_CONTACTS) return false;
    stmt("INSERT INTO contacts (user_id, contact_id, created_at) VALUES (?, ?, ?)").run(userId, found.id, Date.now());
    return true;
  });
  if (!added) return { ok: false, reason: `Контактов может быть не больше ${MAX_CONTACTS}`, status: 400 };
  return { ok: true, contact: contactView(userId, found as User & { username: string }) };
}

export async function removeContact(
  userId: string,
  username: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const user = userByUsername(normalizeUsername(username));
  if (!user) return { ok: false, reason: "Пользователь не найден" };
  write(() => {
    stmt("DELETE FROM contacts WHERE user_id = ? AND contact_id = ?").run(userId, user.id);
  });
  return { ok: true };
}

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
  lastSeenHidden: boolean; // человек скрыл время — «был(а) недавно»
  isContact: boolean; // я добавил этого человека в контакты
  // Только у ботов: признак и то, что бот умеет (описание и команды).
  isBot?: boolean;
  bot?: { description: string; commands: BotCommand[] };
};

// Профиль для экрана и попапа: номер — по правилу phoneVisibleTo.
export async function publicProfile(
  viewerId: string,
  username: string,
): Promise<{ own: boolean; profile: PublicProfile } | null> {
  const normalized = username.trim().toLowerCase();
  const user = userByUsername(normalized);
  if (!user) return null;
  return {
    own: user.id === viewerId,
    profile: {
      username: user.username ?? normalized,
      firstName: user.firstName,
      lastName: user.lastName,
      fullName: displayFullName(user),
      phone: phoneVisibleTo(user, viewerId),
      bio: user.bio,
      avatar: user.avatar,
      emoji: user.emoji,
      color: user.color,
      gradient: user.gradient,
      memberSince: user.createdAt,
      ...presenceFor(viewerId, user),
      isContact: isContact(viewerId, user.id),
      ...(user.isBot
        ? {
            isBot: true,
            bot:
              user.id === BOTFATHER_ID
                ? { description: user.bio, commands: BOTFATHER_COMMANDS }
                : { description: botByUserId(user.id)?.description ?? "", commands: botByUserId(user.id)?.commands ?? [] },
          }
        : {}),
    },
  };
}
