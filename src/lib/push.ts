import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import webpush from "web-push";
import { loadDb, saveDb, transaction, type PushSubscriptionRecord } from "@/lib/db";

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

type PushPayload = {
  title: string;
  body: string;
  chatId?: string;
  tag?: string;
  // "call" — входящий звонок: уведомление висит, пока его не тронут.
  kind?: "call";
};

// Отправка всем устройствам пользователя. Протухшие подписки (410) удаляем.
export async function pushToUser(
  userId: string,
  payload: PushPayload,
): Promise<void> {
  const db = await loadDb();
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
