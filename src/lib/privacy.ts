import { lastSeenOf, stmt, write } from "./db";
import { SUPPORT_USER_ID } from "./support";

/*
  Приватность: кто видит «в сети» и «был(а) в …», кто может звонить и
  через сколько месяцев без входа аккаунт удаляется сам. Контракт с
  приложением — docs/api.md (GET/POST /api/profile, поле privacy).
*/

export type Audience = "everyone" | "contacts" | "nobody";
const AUDIENCES: Audience[] = ["everyone", "contacts", "nobody"];

export function isAudience(value: unknown): value is Audience {
  return typeof value === "string" && (AUDIENCES as string[]).includes(value);
}

// 0 — не удалять. Месяц для удаления — 30 дней.
export const ACCOUNT_TTL_MONTHS = [0, 1, 3, 6, 12] as const;
const MONTH_MS = 30 * 24 * 60 * 60 * 1000;

export function isAccountTtl(value: unknown): value is number {
  return typeof value === "number" && (ACCOUNT_TTL_MONTHS as readonly number[]).includes(value);
}

export type PrivacySettings = {
  lastSeen: Audience;
  calls: Audience;
  accountTtlMonths: number;
};

type PrivacyRow = { last_seen_privacy: string; calls_privacy: string; account_ttl_months: number };

export function privacyOf(userId: string): PrivacySettings {
  const row = stmt("SELECT last_seen_privacy, calls_privacy, account_ttl_months FROM users WHERE id = ?").get(userId) as
    | PrivacyRow
    | undefined;
  return {
    lastSeen: isAudience(row?.last_seen_privacy) ? row.last_seen_privacy : "everyone",
    calls: isAudience(row?.calls_privacy) ? row.calls_privacy : "everyone",
    accountTtlMonths: isAccountTtl(row?.account_ttl_months) ? row.account_ttl_months : 0,
  };
}

// Разбор privacy из тела POST /api/profile: только известные поля.
export function readPrivacyPatch(value: unknown): { ok: true; patch: Partial<PrivacySettings> } | { ok: false; reason: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, reason: "Некорректные настройки приватности" };
  }
  const { lastSeen, calls, accountTtlMonths } = value as Record<string, unknown>;
  const patch: Partial<PrivacySettings> = {};
  if (lastSeen !== undefined) {
    if (!isAudience(lastSeen)) return { ok: false, reason: "Неизвестная настройка «Был(а) в сети»" };
    patch.lastSeen = lastSeen;
  }
  if (calls !== undefined) {
    if (!isAudience(calls)) return { ok: false, reason: "Неизвестная настройка звонков" };
    patch.calls = calls;
  }
  if (accountTtlMonths !== undefined) {
    if (!isAccountTtl(accountTtlMonths)) return { ok: false, reason: "Срок удаления аккаунта: 0, 1, 3, 6 или 12 месяцев" };
    patch.accountTtlMonths = accountTtlMonths;
  }
  return { ok: true, patch };
}

export function setPrivacy(userId: string, patch: Partial<PrivacySettings>): void {
  write(() => {
    if (patch.lastSeen) stmt("UPDATE users SET last_seen_privacy = ? WHERE id = ?").run(patch.lastSeen, userId);
    if (patch.calls) stmt("UPDATE users SET calls_privacy = ? WHERE id = ?").run(patch.calls, userId);
    if (patch.accountTtlMonths !== undefined) {
      stmt("UPDATE users SET account_ttl_months = ? WHERE id = ?").run(patch.accountTtlMonths, userId);
    }
  });
}

// Разрешает ли настройка владельца что-то зрителю. «Контакты» — владелец
// сам добавил зрителя в свои контакты (как у номера телефона и групп).
export function audienceAllows(audience: Audience, ownerId: string, viewerId: string): boolean {
  if (ownerId === viewerId || audience === "everyone") return true;
  if (audience === "nobody") return false;
  return stmt("SELECT 1 FROM contacts WHERE user_id = ? AND contact_id = ?").get(ownerId, viewerId) !== undefined;
}

/* ---------- «В сети» ---------- */

export const ONLINE_WINDOW_MS = 60_000; // «в сети», если активен за последнюю минуту

export function isOnline(lastSeenAt: number): boolean {
  return Date.now() - lastSeenAt < ONLINE_WINDOW_MS;
}

export type Presence = {
  online: boolean;
  lastSeenAt: number | null;
  // Человек скрыл время: приложение пишет «был(а) недавно».
  lastSeenHidden: boolean;
};

// Что зритель видит о присутствии человека. Kilin всегда «в сети».
export function presenceFor(viewerId: string, user: { id: string; lastSeenAt: number }): Presence {
  if (user.id === SUPPORT_USER_ID) return { online: true, lastSeenAt: user.lastSeenAt || null, lastSeenHidden: false };
  if (!audienceAllows(privacyOf(user.id).lastSeen, user.id, viewerId)) {
    return { online: false, lastSeenAt: null, lastSeenHidden: true };
  }
  return { online: isOnline(user.lastSeenAt), lastSeenAt: user.lastSeenAt || null, lastSeenHidden: false };
}

/* ---------- Звонки ---------- */

export function canCall(callerId: string, targetId: string): boolean {
  if (targetId === SUPPORT_USER_ID) return false;
  return audienceAllows(privacyOf(targetId).calls, targetId, callerId);
}

/* ---------- Самоудаление неактивных аккаунтов ---------- */

// Кого пора удалить: срок задан и с последнего входа (или регистрации,
// если входа не было) прошло больше него. Kilin не удаляется никогда.
export function inactiveAccounts(now = Date.now()): string[] {
  const rows = stmt(
    "SELECT id, created_at, last_seen_at, account_ttl_months FROM users WHERE account_ttl_months > 0 AND id <> ?",
  ).all(SUPPORT_USER_ID) as { id: string; created_at: number; last_seen_at: number; account_ttl_months: number }[];
  return rows
    .filter((row) => {
      const active = Math.max(row.created_at, lastSeenOf(row.id, row.last_seen_at));
      return now - active > row.account_ttl_months * MONTH_MS;
    })
    .map((row) => row.id);
}
