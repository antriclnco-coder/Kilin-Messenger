import { isDeadToken, sendApns } from "@/lib/apns";
import { loadDb, saveDb, transaction, type ApnsTokenRecord, type Db } from "@/lib/db";

/*
  Push-уведомления в iOS-приложение через APNs (обычные и VoIP для звонков).
  Web Push убран вместе с веб-версией.
*/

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

// Отписка устройства по просьбе пользователя — только его собственного токена:
// чужой токен так не отключить, даже зная его.
export const removeApnsToken = transaction(async function removeApnsToken(
  userId: string,
  token: string,
): Promise<void> {
  const db = await loadDb();
  const before = (db.apnsTokens ?? []).length;
  db.apnsTokens = (db.apnsTokens ?? []).filter((t) => !(t.token === token && t.userId === userId));
  if (db.apnsTokens.length !== before) await saveDb(db);
});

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
  // "NOTICE" — «Системные уведомления»: без действия «Ответить».
  category?: "NOTICE";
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
          category: payload.kind === "call" ? "CALL" : (payload.category ?? "MESSAGE"),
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

// Отправка на все iOS-устройства пользователя; протухшие токены удаляем.
export async function pushToUser(
  userId: string,
  payload: PushPayload,
): Promise<void> {
  const db = await loadDb();
  await pushToApns(db, userId, payload).catch(() => undefined);
}
