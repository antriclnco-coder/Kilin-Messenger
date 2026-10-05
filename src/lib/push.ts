import { isDeadToken, sendApns } from "@/lib/apns";
import { idList, stmt, write, type ApnsTokenRecord } from "@/lib/db";

/*
  Push-уведомления в iOS-приложение через APNs (обычные и VoIP для звонков).
  Web Push убран вместе с веб-версией.
*/

/* ----- APNs-токены iOS-приложения ----- */

export async function saveApnsToken(
  userId: string,
  record: Omit<ApnsTokenRecord, "userId" | "createdAt">,
): Promise<void> {
  // Токен принадлежит устройству: после смены аккаунта он переезжает к новому.
  write(() => {
    stmt(`
      INSERT OR REPLACE INTO apns_tokens (token, user_id, session_id, kind, environment, bundle_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      record.token,
      userId,
      record.sessionId ?? null,
      record.kind,
      record.environment,
      record.bundleId,
      Date.now(),
    );
  });
}

function removeApnsTokens(tokens: string[]): void {
  write(() => {
    stmt("DELETE FROM apns_tokens WHERE token IN (SELECT value FROM json_each(?))").run(idList(tokens));
  });
}

// Отписка устройства по просьбе пользователя — только его собственного токена:
// чужой токен так не отключить, даже зная его.
export async function removeApnsToken(userId: string, token: string): Promise<void> {
  write(() => {
    stmt("DELETE FROM apns_tokens WHERE token = ? AND user_id = ?").run(token, userId);
  });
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
  // "NOTICE" — «Системные уведомления»: без действия «Ответить».
  category?: "NOTICE";
};

// Сколько непрочитанных у пользователя во всех чатах со звуком — для бейджа иконки.
export function unreadTotal(userId: string): number {
  const row = stmt(`
    SELECT COUNT(*) AS n FROM chat_members cm
    JOIN messages m ON m.chat_id = cm.chat_id AND m.seq > cm.read_seq AND m.sender_id <> cm.user_id
    WHERE cm.user_id = ? AND cm.muted = 0
      AND NOT EXISTS (SELECT 1 FROM channels b WHERE b.chat_id = cm.chat_id AND b.banned = 1)`).get(userId) as { n: number };
  return row.n;
}

type TokenRow = { token: string; kind: string; environment: string; bundle_id: string };

async function pushToApns(userId: string, payload: PushPayload): Promise<void> {
  const tokens = stmt("SELECT token, kind, environment, bundle_id FROM apns_tokens WHERE user_id = ?").all(userId) as TokenRow[];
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
          badge: unreadTotal(userId),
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
        environment: record.environment as ApnsTokenRecord["environment"],
        topic: record.bundle_id,
        collapseId: useVoip ? undefined : payload.tag,
        expiration: useVoip ? 0 : undefined,
      });
      if (isDeadToken(result)) dead.push(record.token);
      else if (!result.ok && result.reason !== "NotConfigured") console.error(`apns: ${result.status} ${result.reason}`);
    }),
  );
  if (dead.length > 0) removeApnsTokens(dead);
}

// Спойлер ||текст|| в уведомлении не раскрываем (в приложении он
// открывается нажатием) — как в превью списка чатов.
export function hideSpoilers(text: string): string {
  return text.replace(/\|\|(?=\S)([^\n]+?)\|\|/g, (_, inner: string) => "░".repeat(Math.min([...inner].length, 40)));
}

// Отправка на все iOS-устройства пользователя; протухшие токены удаляем.
export async function pushToUser(userId: string, payload: PushPayload): Promise<void> {
  // Тело — не длиннее 240 символов: у APNs предел полезной нагрузки 4 КБ, а сообщения бывают длинными.
  const chars = [...hideSpoilers(payload.body)];
  const body = chars.length > 240 ? `${chars.slice(0, 239).join("")}…` : chars.join("");
  await pushToApns(userId, { ...payload, body }).catch((e) => console.error("push:", e instanceof Error ? e.message : e));
}
