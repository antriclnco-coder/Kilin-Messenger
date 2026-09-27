import { randomBytes } from "node:crypto";
import { loadDb, redisCommand, redisEnabled } from "@/lib/db";
import { SUPPORT_USER_ID } from "@/lib/support";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/*
  Сигналинг звонков (WebRTC). Транспорт — опрос REST-роута /api/calls:
  Vercel serverless не держит WebSocket, поэтому offer/answer/ICE-кандидаты
  лежат в Redis с TTL (звонок без движения протухает сам) и забираются
  клиентами раз в секунду.

  Ключи:
    call-chat:<chatId>        — состояние звонка в чате (offer/answer/status)
    call-user:<userId>        — указатель «в каком чате у меня звонок»
    call-ice:<chatId>:<role>  — ICE-кандидаты, ждущие роль (from|to)
    call-seen:<chatId>:<role> — когда роль последний раз опрашивала сервер

  По call-seen видно, что собеседник пропал (закрыл вкладку, потерял сеть):
  такой звонок завершается сам и не держит линию «занятой».
*/

const DATA_DIR = path.join(process.cwd(), ".data");
const CALLS_FILE = path.join(DATA_DIR, "calls.json");
const TTL_SECONDS = 120; // звонок целиком исчезает через 2 минуты тишины
const RING_MS = 45_000; // сколько звонит без ответа
const STALE_MS = 25_000; // столько без опроса — сторона считается пропавшей

export type CallRole = "from" | "to";
export type Sdp = { type: string; sdp: string };

export type CallState = {
  id: string;
  chatId: string;
  fromUserId: string;
  toUserId: string;
  status: "ringing" | "active" | "ended";
  // Номер переговоров: растёт, когда звонящий перезапускает соединение
  // (сменилась сеть). Answer относится к offer с тем же номером.
  rev: number;
  offer?: Sdp;
  answer?: Sdp;
  // Кто закончил: звонящему нужно понять «отклонили» или «сбросили».
  endedBy?: CallRole;
  // Звонок закрыт сервером, потому что одна из сторон пропала.
  lost?: boolean;
  updatedAt: number;
};

/* ----- Хранилище: Redis на Vercel, файл локально ----- */

type LocalEntry = { v: unknown; exp: number };

// Локальный фолбэк для разработки без Redis. Все операции идут по очереди:
// параллельные запросы иначе затирают друг другу файл.
let localQueue: Promise<unknown> = Promise.resolve();
function withLocal<T>(fn: (store: Record<string, LocalEntry>) => T): Promise<T> {
  const run = localQueue.then(async () => {
    let raw = "";
    let store: Record<string, LocalEntry> = {};
    try {
      raw = await readFile(CALLS_FILE, "utf8");
      store = JSON.parse(raw) as Record<string, LocalEntry>;
    } catch {
      // Файла нет — начинаем с пустого.
    }
    const now = Date.now();
    for (const [key, entry] of Object.entries(store)) {
      if (!entry || typeof entry !== "object" || !("exp" in entry) || entry.exp <= now) delete store[key];
    }
    const result = fn(store);
    // Чтение (приложение ищет входящий звонок раз в 2 с) ничего не меняет —
    // файл переписываем, только если что-то изменилось.
    const next = JSON.stringify(store);
    if (next !== raw) {
      await mkdir(DATA_DIR, { recursive: true });
      await writeFile(CALLS_FILE + ".tmp", next);
      await rename(CALLS_FILE + ".tmp", CALLS_FILE);
    }
    return result;
  });
  localQueue = run.catch(() => undefined);
  return run;
}

async function kvGet<T>(key: string): Promise<T | null> {
  if (redisEnabled) {
    try {
      const raw = (await redisCommand(["GET", key])) as string | null;
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  }
  return withLocal((store) => (store[key]?.v as T | undefined) ?? null);
}

async function kvSet(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  if (redisEnabled) {
    await redisCommand(["SET", key, JSON.stringify(value), "EX", String(ttlSeconds)]);
    return;
  }
  await withLocal((store) => {
    store[key] = { v: value, exp: Date.now() + ttlSeconds * 1000 };
  });
}

async function kvDel(keys: string[]): Promise<void> {
  if (redisEnabled) {
    try {
      await redisCommand(["DEL", ...keys]);
    } catch {
      // Уже протухло — не страшно.
    }
    return;
  }
  await withLocal((store) => {
    for (const key of keys) delete store[key];
  });
}

async function kvExpire(keys: string[], ttlSeconds: number): Promise<void> {
  if (redisEnabled) {
    try {
      await redisCommand(keys.map((key) => ["EXPIRE", key, String(ttlSeconds)]));
    } catch {
      // Не критично: ключи пересоздадутся следующим действием.
    }
    return;
  }
  await withLocal((store) => {
    for (const key of keys) if (store[key]) store[key].exp = Date.now() + ttlSeconds * 1000;
  });
}

const chatKey = (chatId: string) => `call-chat:${chatId}`;
const userKey = (userId: string) => `call-user:${userId}`;
const iceKey = (chatId: string, role: CallRole) => `call-ice:${chatId}:${role}`;
const seenKey = (chatId: string, role: CallRole) => `call-seen:${chatId}:${role}`;
const other = (role: CallRole): CallRole => (role === "from" ? "to" : "from");

/* ----- Состояние звонка ----- */

// Кому звоним: только в личном чате двух людей — не в группе,
// не в «Избранном» и не Kilin (отвечать на звонок там некому).
async function callee(chatId: string, fromUserId: string): Promise<{ ok: true; toUserId: string } | { ok: false; reason: string }> {
  const db = await loadDb();
  const chat = db.chats.find((c) => c.id === chatId);
  if (!chat || !chat.members.includes(fromUserId)) return { ok: false, reason: "Чат не найден" };
  const toUserId = chat.members.find((id) => id !== fromUserId);
  if (chat.kind !== "dm" || chat.members.length !== 2 || !toUserId || toUserId === SUPPORT_USER_ID) {
    return { ok: false, reason: "Звонить можно только в личном чате" };
  }
  return { ok: true, toUserId };
}

export async function getChatCall(chatId: string): Promise<CallState | null> {
  const call = await kvGet<CallState>(chatKey(chatId));
  return call ? { ...call, rev: call.rev ?? 0 } : null;
}

async function setChatCall(call: CallState): Promise<void> {
  await kvSet(chatKey(call.chatId), call, TTL_SECONDS);
}

// Звонок заканчивается, но клиенту нужно узнать финал, поэтому запись
// «ended» живёт ещё 30 секунд. Указатели и кандидаты убираем сразу.
async function endChatCall(call: CallState, endedBy: CallRole, lost = false): Promise<CallState> {
  const ended: CallState = { ...call, status: "ended", endedBy, lost, updatedAt: Date.now() };
  await kvSet(chatKey(call.chatId), ended, 30);
  await clearCallKeys(call);
  return ended;
}

async function clearCallKeys(call: CallState): Promise<void> {
  const pointers = await Promise.all(
    [call.fromUserId, call.toUserId].map((id) => kvGet<{ chatId: string }>(userKey(id))),
  );
  // Указатель мог уже смениться на новый звонок в другом чате — его не трогаем.
  const ownPointers = [call.fromUserId, call.toUserId]
    .filter((_, i) => pointers[i]?.chatId === call.chatId)
    .map(userKey);
  await kvDel([
    ...ownPointers,
    iceKey(call.chatId, "from"),
    iceKey(call.chatId, "to"),
    seenKey(call.chatId, "from"),
    seenKey(call.chatId, "to"),
  ]);
}

export async function getUserCallChat(userId: string): Promise<string | null> {
  return (await kvGet<{ chatId: string }>(userKey(userId)))?.chatId ?? null;
}

// Сторона, которая должна опрашивать сервер, давно молчит?
async function staleRole(call: CallState): Promise<CallRole | null> {
  if (call.status === "ended") return null;
  const roles: CallRole[] = call.status === "ringing" ? ["from"] : ["from", "to"];
  const now = Date.now();
  for (const role of roles) {
    const seen = (await kvGet<number>(seenKey(call.chatId, role))) ?? call.updatedAt;
    if (now - seen > STALE_MS) return role;
  }
  return null;
}

// Опрос стороны звонка: отмечаем «я на связи», продлеваем ключи и
// закрываем звонок, если собеседник пропал.
export async function heartbeat(call: CallState, role: CallRole): Promise<CallState> {
  if (call.status === "ended") return call;
  await kvSet(seenKey(call.chatId, role), Date.now(), TTL_SECONDS);
  const stale = await staleRole(call);
  if (stale) return endChatCall(call, stale, true);
  await kvExpire(
    [
      chatKey(call.chatId),
      iceKey(call.chatId, "from"),
      iceKey(call.chatId, "to"),
      seenKey(call.chatId, other(role)),
      userKey(call.fromUserId),
      userKey(call.toUserId),
    ],
    TTL_SECONDS,
  );
  return call;
}

// Кандидаты складываются для получателя и забираются им целиком.
export async function pushIce(chatId: string, forRole: CallRole, candidate: unknown): Promise<void> {
  const key = iceKey(chatId, forRole);
  if (redisEnabled) {
    await redisCommand([
      ["RPUSH", key, JSON.stringify(candidate)],
      ["EXPIRE", key, String(TTL_SECONDS)],
    ]);
    return;
  }
  await withLocal((store) => {
    const list = (store[key]?.v as unknown[] | undefined) ?? [];
    store[key] = { v: [...list, candidate], exp: Date.now() + TTL_SECONDS * 1000 };
  });
}

export async function drainIce(chatId: string, role: CallRole): Promise<unknown[]> {
  const key = iceKey(chatId, role);
  if (redisEnabled) {
    try {
      // LPOP с количеством забирает и удаляет одной командой: между
      // «прочитать» и «удалить» новый кандидат не потеряется.
      const raw = (await redisCommand(["LPOP", key, "100"])) as string[] | null;
      return (raw ?? []).map((item) => JSON.parse(item));
    } catch {
      return [];
    }
  }
  return withLocal((store) => {
    const list = (store[key]?.v as unknown[] | undefined) ?? [];
    delete store[key];
    return list;
  });
}

export async function startCall(
  chatId: string,
  fromUserId: string,
  offer: Sdp,
): Promise<{ ok: true; call: CallState } | { ok: false; reason: string }> {
  const target = await callee(chatId, fromUserId);
  if (!target.ok) return target;
  const { toUserId } = target;

  const existing = await getChatCall(chatId);
  if (existing && existing.status !== "ended" && !(await staleRole(existing))) {
    if (existing.status === "active") return { ok: false, reason: "Линия занята" };
    if (Date.now() - existing.updatedAt < RING_MS) return { ok: false, reason: "Уже звоним" };
  }

  // Абонент разговаривает в другом чате — «занято», а не гудки в пустоту.
  const busyChat = await getUserCallChat(toUserId);
  if (busyChat && busyChat !== chatId) {
    const busy = await getChatCall(busyChat);
    if (busy && busy.status !== "ended" && !(await staleRole(busy))) {
      return { ok: false, reason: "Абонент занят" };
    }
  }

  const call: CallState = {
    id: randomBytes(6).toString("hex"),
    chatId,
    fromUserId,
    toUserId,
    status: "ringing",
    rev: 0,
    offer,
    updatedAt: Date.now(),
  };
  // Хвосты прошлого звонка в этом чате новому не нужны.
  await kvDel([iceKey(chatId, "from"), iceKey(chatId, "to"), seenKey(chatId, "to")]);
  await setChatCall(call);
  await Promise.all([
    kvSet(seenKey(chatId, "from"), Date.now(), TTL_SECONDS),
    kvSet(userKey(fromUserId), { chatId }, TTL_SECONDS),
    kvSet(userKey(toUserId), { chatId }, TTL_SECONDS),
  ]);
  return { ok: true, call };
}

// Ответ на первый offer (поднял трубку) или на перезапуск соединения.
export async function answerCall(
  chatId: string,
  userId: string,
  answer: Sdp,
  rev: number,
): Promise<{ ok: boolean; reason?: string }> {
  const call = await getChatCall(chatId);
  if (!call || call.toUserId !== userId || call.status === "ended") {
    return { ok: false, reason: "Звонок уже завершён" };
  }
  if (call.status === "ringing" ? rev !== 0 : rev !== call.rev || call.answer) {
    return { ok: false, reason: "Звонок уже принят" };
  }
  await setChatCall({ ...call, status: "active", answer, updatedAt: Date.now() });
  await kvSet(seenKey(chatId, "to"), Date.now(), TTL_SECONDS);
  return { ok: true };
}

// Звонящий перезапускает соединение (ICE restart) новым offer.
export async function reofferCall(
  chatId: string,
  userId: string,
  offer: Sdp,
): Promise<{ ok: true; rev: number } | { ok: false }> {
  const call = await getChatCall(chatId);
  if (!call || call.fromUserId !== userId || call.status !== "active") return { ok: false };
  const rev = call.rev + 1;
  await setChatCall({ ...call, rev, offer, answer: undefined, updatedAt: Date.now() });
  return { ok: true, rev };
}

export async function endCall(chatId: string, userId: string): Promise<{ ok: boolean }> {
  const call = await getChatCall(chatId);
  if (!call || (call.fromUserId !== userId && call.toUserId !== userId)) return { ok: false };
  if (call.status !== "ended") await endChatCall(call, userId === call.fromUserId ? "from" : "to");
  return { ok: true };
}

// Отклонить можно только ещё звонящий вызов: иначе второе устройство
// по таймауту сбросило бы разговор, принятый на первом.
export async function declineCall(chatId: string, userId: string): Promise<{ ok: boolean }> {
  const call = await getChatCall(chatId);
  if (!call || call.toUserId !== userId || call.status !== "ringing") return { ok: false };
  await endChatCall(call, "to");
  return { ok: true };
}

// Звонящий снял вызов до ответа. Собеседник видит «ended», а не пустоту,
// и сразу перестаёт звонить.
export async function cancelCall(
  chatId: string,
  userId: string,
): Promise<{ ok: true; toUserId: string } | { ok: false }> {
  const call = await getChatCall(chatId);
  if (!call || call.fromUserId !== userId || call.status !== "ringing") return { ok: false };
  await endChatCall(call, "from");
  return { ok: true, toUserId: call.toUserId };
}
