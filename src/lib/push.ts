import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import webpush from "web-push";
import { isDeadToken, sendApns } from "@/lib/apns";
import { loadDb, saveDb, transaction, type ApnsTokenRecord, type Db, type PushSubscriptionRecord } from "@/lib/db";

/*
  Web Push (работает на iOS только у приложения с экрана «Домой», iOS 16.4+).

  VAPID-ключи — пара «сервер подписывает, браузер проверяет». Генерируем их
  один раз и храним рядом с базой: перегенерация делает все существующие
  подписки недействительными.
*/

const DATA_DIR = path.join(process.cwd(), ".data");
const VAPID_FILE = path.join(DATA_DIR, "vapid.json");
const SUBJECT = "mailto:support@kilin.app";

type VapidKeys = { publicKey: string; privateKey: string };

let cachedKeys: VapidKeys | null = null;

export async function getVapidKeys(): Promise<VapidKeys> {
  if (cachedKeys) return cachedKeys;
  // На Vercel файловая система нежизненна — ключи приносим переменными
  // окружения (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY).
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    cachedKeys = {
      publicKey: process.env.VAPID_PUBLIC_KEY,
      privateKey: process.env.VAPID_PRIVATE_KEY,
    };
    return cachedKeys;
  }
  await mkdir(DATA_DIR, { recursive: true });
  try {
    const raw = JSON.parse(await readFile(VAPID_FILE, "utf8")) as VapidKeys;
    if (raw.publicKey && raw.privateKey) {
      cachedKeys = raw;
      return raw;
    }
  } catch {
    // Файла ещё нет — сгенерируем ниже.
  }
  const keys = webpush.generateVAPIDKeys();
  cachedKeys = keys;
  await writeFile(VAPID_FILE, JSON.stringify(keys), "utf8");
  return keys;
}

export async function getVapidPublicKey(): Promise<string> {
  return (await getVapidKeys()).publicKey;
}

export const saveSubscription = transaction(async function saveSubscription(
  userId: string,
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
): Promise<void> {
  const db = await loadDb();
  const records = db.pushSubscriptions ?? [];
  // Одна подписка = один endpoint. Повторная регистрация обновляет запись.
  const next: PushSubscriptionRecord[] = [
    ...records.filter((r) => r.endpoint !== subscription.endpoint),
    { userId, endpoint: subscription.endpoint, keys: subscription.keys, createdAt: Date.now() },
  ];
  db.pushSubscriptions = next;
  await saveDb(db);
});

const removeSubscriptions = transaction(async function removeSubscriptions(endpoints: string[]): Promise<void> {
  const db = await loadDb();
  db.pushSubscriptions = (db.pushSubscriptions ?? []).filter((r) => !endpoints.includes(r.endpoint));
  await saveDb(db);
});

export async function removeSubscription(endpoint: string): Promise<void> {
  await removeSubscriptions([endpoint]);
}

export const removeUserSubscriptions = transaction(async function removeUserSubscriptions(userId: string): Promise<void> {
  const db = await loadDb();
  db.pushSubscriptions = (db.pushSubscriptions ?? []).filter((r) => r.userId !== userId);
  await saveDb(db);
});

/* ----- APNs-токены iOS-приложения ----- */

export const saveApnsToken = transaction(async function saveApnsToken(
  userId: string,
  record: Omit<ApnsTokenRecord, "userId" | "createdAt">,
): Promise<void> {
  const db = await loadDb();
  // Токен принадлежит устройству: после смены аккаунта он переезжает к новому.
  db.apnsTokens = [
    ...(db.apnsTokens ?? []).filter((t) => t.token !== record.token),
    { ...record, userId, createdAt: Date.now() },
  ];
  await saveDb(db);
});

const removeApnsTokens = transaction(async function removeApnsTokens(tokens: string[]): Promise<void> {
  const db = await loadDb();
  db.apnsTokens = (db.apnsTokens ?? []).filter((t) => !tokens.includes(t.token));
  await saveDb(db);
});

export async function removeApnsToken(token: string): Promise<void> {
  await removeApnsTokens([token]);
}

type PushPayload = {
  title: string;
  body: string;
  chatId?: string;
  tag?: string;
  // "call" — входящий звонок: уведомление висит, пока его не тронут.
  kind?: "call";
  messageId?: string;
  callId?: string;
  sender?: string; // username отправителя — для аватарки в уведомлении iOS
  group?: string | null; // название группы — для communication notifications
};

// Сколько непрочитанных у пользователя во всех чатах — для бейджа иконки.
function unreadTotal(db: Db, userId: string): number {
  const mine = new Set(
    db.chats.filter((c) => c.members.includes(userId) && !(c.mutedBy ?? []).includes(userId)).map((c) => c.id),
  );
  return db.messages.filter(
    (m) => mine.has(m.chatId) && m.senderId !== userId && !m.readBy.includes(userId),
  ).length;
}

async function pushToApns(db: Db, userId: string, payload: PushPayload): Promise<void> {
  const tokens = (db.apnsTokens ?? []).filter((t) => t.userId === userId);
  if (tokens.length === 0) return;
  const voip = tokens.filter((t) => t.kind === "voip");
  // Звонок будит приложение через PushKit; если VoIP-токена нет — обычный баннер.
  const useVoip = payload.kind === "call" && voip.length > 0;
  const targets = useVoip ? voip : tokens.filter((t) => t.kind === "alert");

  const body = useVoip
    ? { callId: payload.callId, chatId: payload.chatId, caller: payload.title }
    : {
        aps: {
          alert: { title: payload.title, body: payload.body },
          sound: "default",
          badge: unreadTotal(db, userId),
          "mutable-content": 1,
          "thread-id": payload.chatId,
          category: payload.kind === "call" ? "CALL" : "MESSAGE",
        },
        chatId: payload.chatId,
        messageId: payload.messageId,
        sender: payload.sender,
        group: payload.group ?? null,
      };

  const dead: string[] = [];
  await Promise.all(
    targets.map(async (record) => {
      const result = await sendApns(record.token, body, {
        pushType: useVoip ? "voip" : "alert",
        environment: record.environment,
        topic: record.bundleId,
        collapseId: useVoip ? undefined : payload.tag,
        expiration: useVoip ? 0 : undefined,
      });
      if (isDeadToken(result)) dead.push(record.token);
    }),
  );
  if (dead.length > 0) await removeApnsTokens(dead);
}

// Отправка всем устройствам пользователя: браузерам (Web Push) и iOS (APNs).
// Протухшие подписки и токены удаляем.
export async function pushToUser(
  userId: string,
  payload: PushPayload,
): Promise<void> {
  const db = await loadDb();
  await Promise.all([pushToWeb(db, userId, payload), pushToApns(db, userId, payload).catch(() => undefined)]);
}

async function pushToWeb(db: Db, userId: string, payload: PushPayload): Promise<void> {
  const records = (db.pushSubscriptions ?? []).filter((r) => r.userId === userId);
  if (records.length === 0) return;
  const keys = await getVapidKeys();
  webpush.setVapidDetails(SUBJECT, keys.publicKey, keys.privateKey);

  const dead: string[] = [];
  await Promise.all(
    records.map(async (record) => {
      try {
        await webpush.sendNotification(
          { endpoint: record.endpoint, keys: record.keys },
          JSON.stringify(payload),
        );
      } catch (err) {
        const code =
          typeof err === "object" && err !== null && "statusCode" in err
            ? (err as { statusCode?: number }).statusCode
            : undefined;
        if (code === 404 || code === 410) dead.push(record.endpoint);
      }
    }),
  );
  // Отправка шла по сети — чистим уже отдельной транзакцией на свежей базе.
  if (dead.length > 0) await removeSubscriptions(dead);
}
