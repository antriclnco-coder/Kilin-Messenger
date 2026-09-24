import { randomBytes } from "node:crypto";
import { loadDb, redisCommand, redisEnabled } from "@/lib/db";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/*
  Сигналинг звонков (WebRTC). Транспорт — опрос REST-роута /api/calls:
  Vercel serverless не держит WebSocket, поэтому offer/answer/ICE-кандидаты
  лежат в Redis с TTL (звонок без движения протухает сам) и забираются
  клиентами раз в секунду-две.

  Ключи:
    call-chat:<chatId>        — состояние звонка в чате (offer/answer/status)
    call-user:<userId>        — указатель «в каком чате у меня звонок»
    call-ice:<chatId>:<role>  — список ICE-кандидатов роли (from|to)
*/

const DATA_DIR = path.join(process.cwd(), ".data");
const CALLS_FILE = path.join(DATA_DIR, "calls.json");
const TTL_SECONDS = 120; // звонок целиком исчезает из Redis через 2 минуты тишины

export type CallRole = "from" | "to";

export type CallState = {
  id: string;
  chatId: string;
  fromUserId: string;
  toUserId: string;
  status: "ringing" | "active" | "ended";
  offer?: { type: string; sdp: string };
  answer?: { type: string; sdp: string };
  // Кто и когда закончил: to-стороне нужно понять «отклонили» или «сбросили».
  endedBy?: CallRole;
  updatedAt: number;
};

// Локальный фолбэк для разработки без Redis.
async function readLocalCalls(): Promise<Record<string, CallState>> {
  try {
    return JSON.parse(await readFile(CALLS_FILE, "utf8")) as Record<string, CallState>;
  } catch {
    return {};
  }
}

async function writeLocalCalls(calls: Record<string, CallState>): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true });
  const tmp = CALLS_FILE + ".tmp";
  await writeFile(tmp, JSON.stringify(calls, null, 2));
  await rename(tmp, CALLS_FILE);
}

async function redisSet(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
  const command = ttlSeconds
    ? ["SET", key, JSON.stringify(value), "EX", String(ttlSeconds)]
    : ["SET", key, JSON.stringify(value)];
  await redisCommand(command);
}

async function redisGet<T>(key: string): Promise<T | null> {
  const raw = (await redisCommand(["GET", key])) as string | null;
  return raw ? (JSON.parse(raw) as T) : null;
}

// Участники чата по id: звонок можно звать только в личном чате.
export async function chatMembers(chatId: string): Promise<string[] | null> {
  const db = await loadDb();
  const chat = db.chats.find((c) => c.id === chatId);
  return chat ? chat.members : null;
}

export async function getChatCall(chatId: string): Promise<CallState | null> {
  if (redisEnabled) {
    try {
      return await redisGet<CallState>(`call-chat:${chatId}`);
    } catch {
      return null;
    }
  }
  return (await readLocalCalls())[chatId] ?? null;
}

async function setChatCall(call: CallState): Promise<void> {
  if (redisEnabled) {
    await redisSet(`call-chat:${call.chatId}`, call, TTL_SECONDS);
    return;
  }
  const calls = await readLocalCalls();
  calls[call.chatId] = call;
  await writeLocalCalls(calls);
}

async function deleteChatCall(chatId: string): Promise<void> {
  if (redisEnabled) {
    try {
      await redisCommand(["DEL", `call-chat:${chatId}`]);
    } catch {
      // Уже протухло — не страшно.
    }
    return;
  }
  const calls = await readLocalCalls();
  delete calls[chatId];
  await writeLocalCalls(calls);
}

// Звонок заканчивается, но клиенту нужно узнать финал, поэтому запись
// «ended» живёт ещё 30 секунд и убирается следующим опросом.
async function endChatCall(call: CallState, endedBy: CallRole): Promise<void> {
  const ended: CallState = { ...call, status: "ended", endedBy, updatedAt: Date.now() };
  if (redisEnabled) {
    await redisSet(`call-chat:${call.chatId}`, ended, 30);
    return;
  }
  const calls = await readLocalCalls();
  calls[call.chatId] = ended;
  await writeLocalCalls(calls);
  setTimeout(() => {
    void deleteChatCall(call.chatId);
  }, 30_000);
}

// Указатели «у пользователя идёт звонок» — чтобы второй звонок в тот же
// чат занял линию, а занятый абонент не ловил второй входящий.
export async function setUserCall(userId: string, chatId: string | null): Promise<void> {
  if (redisEnabled) {
    if (chatId) {
      await redisSet(`call-user:${userId}`, { chatId }, TTL_SECONDS);
    } else {
      try {
        await redisCommand(["DEL", `call-user:${userId}`]);
      } catch {
        // Нет ключа — ок.
      }
    }
    return;
  }
  const calls = await readLocalCalls();
  const key = `user:${userId}`;
  if (chatId) calls[key] = { ...calls[key], id: key, chatId, fromUserId: "", toUserId: "", status: "active" } as CallState;
  else delete calls[key];
  await writeLocalCalls(calls);
}

export async function getUserCallChat(userId: string): Promise<string | null> {
  if (redisEnabled) {
    try {
      const value = await redisGet<{ chatId: string }>(`call-user:${userId}`);
      return value?.chatId ?? null;
    } catch {
      return null;
    }
  }
  const calls = await readLocalCalls();
  return calls[`user:${userId}`]?.chatId ?? null;
}

export async function pushIce(chatId: string, role: CallRole, candidate: unknown): Promise<void> {
  const key = `call-ice:${chatId}:${role}`;
  if (redisEnabled) {
    await redisCommand(["RPUSH", key, JSON.stringify(candidate)]);
    await redisCommand(["EXPIRE", key, String(TTL_SECONDS)]);
    return;
  }
  const calls = await readLocalCalls();
  const bucket = (calls[key]?.id ? (calls[key] as unknown as { ice: unknown[] }).ice : []) as unknown[];
  bucket.push(candidate);
  calls[key] = { ...(calls[key] ?? {}), id: "ice", chatId, fromUserId: "", toUserId: "", status: "active", ...({ ice: bucket } as object) } as CallState;
  await writeLocalCalls(calls);
}

export async function drainIce(chatId: string, role: CallRole): Promise<unknown[]> {
  const key = `call-ice:${chatId}:${role}`;
  if (redisEnabled) {
    try {
      const raw = (await redisCommand(["LRANGE", key, "0", "-1"])) as string[];
      if (raw.length > 0) await redisCommand(["DEL", key]);
      return raw.map((item) => JSON.parse(item));
    } catch {
      return [];
    }
  }
  const calls = await readLocalCalls();
  const bucket = (calls[key] as unknown as { ice?: unknown[] } | undefined)?.ice ?? [];
  if (bucket.length > 0) {
    delete calls[key];
    await writeLocalCalls(calls);
  }
  return bucket;
}

// Продление жизни ключей во время звонка: без этого Redis убивает состояние
// через TTL_SECONDS, и длинный разговор теряет сигналинг.
export async function touchCall(chatId: string, members: string[]): Promise<void> {
  if (!redisEnabled) return;
  try {
    const command = [
      ["EXPIRE", `call-chat:${chatId}`, String(TTL_SECONDS)],
      ["EXPIRE", `call-ice:${chatId}:from`, String(TTL_SECONDS)],
      ["EXPIRE", `call-ice:${chatId}:to`, String(TTL_SECONDS)],
      ...members.map((id) => ["EXPIRE", `call-user:${id}`, String(TTL_SECONDS)]),
    ];
    await redisCommand(command);
  } catch {
    // Не критично: ключи пересоздадутся следующим действием.
  }
}

function clearUserCalls(members: string[]): Promise<void>[] {
  return members.map((memberId) => setUserCall(memberId, null));
}

export async function startCall(
  chatId: string,
  fromUserId: string,
  offer: { type: string; sdp: string },
): Promise<{ ok: true; call: CallState } | { ok: false; reason: string }> {
  const members = await chatMembers(chatId);
  if (!members || members.length !== 2 || !members.includes(fromUserId)) {
    return { ok: false, reason: "Чат не найден" };
  }
  const toUserId = members.find((id) => id !== fromUserId) as string;

  const existing = await getChatCall(chatId);
  if (existing && existing.status === "active") {
    return { ok: false, reason: "Линия занята" };
  }
  // Прозвеневший и не отвеченный звонок можно перезвонить.
  if (existing && existing.status === "ringing" && Date.now() - existing.updatedAt < 45_000) {
    return { ok: false, reason: "Уже звоним" };
  }

  const call: CallState = {
    id: randomBytes(6).toString("hex"),
    chatId,
    fromUserId,
    toUserId,
    status: "ringing",
    offer,
    updatedAt: Date.now(),
  };
  await setChatCall(call);
  await Promise.all([
    setUserCall(fromUserId, chatId),
    setUserCall(toUserId, chatId),
  ]);
  return { ok: true, call };
}

export async function answerCall(
  chatId: string,
  userId: string,
  answer: { type: string; sdp: string },
): Promise<{ ok: boolean; reason?: string }> {
  const call = await getChatCall(chatId);
  if (!call || call.toUserId !== userId || call.status !== "ringing") {
    return { ok: false, reason: "Звонок не найден" };
  }
  await setChatCall({ ...call, status: "active", answer, updatedAt: Date.now() });
  return { ok: true };
}

export async function endCall(
  chatId: string,
  userId: string,
): Promise<{ ok: boolean; members?: string[] }> {
  const call = await getChatCall(chatId);
  if (!call || (call.fromUserId !== userId && call.toUserId !== userId)) {
    return { ok: false };
  }
  const members = [call.fromUserId, call.toUserId];
  if (call.status !== "ended") {
    await endChatCall(call, userId === call.fromUserId ? "from" : "to");
  } else {
    // Вторая сторона уже попрощалась — прибираем полностью.
    await deleteChatCall(chatId);
    await Promise.all(clearUserCalls(members));
  }
  return { ok: true, members };
}

export async function declineCall(chatId: string, userId: string): Promise<{ ok: boolean }> {
  const call = await getChatCall(chatId);
  if (!call || call.toUserId !== userId) return { ok: false };
  await endChatCall(call, "to");
  await setUserCall(userId, null);
  return { ok: true };
}

// Прозвенел без ответа — звонящему даём снять трубку, чтобы не ждать 30 секунд.
export async function cancelCall(chatId: string, userId: string): Promise<{ ok: boolean }> {
  const call = await getChatCall(chatId);
  if (!call || call.fromUserId !== userId || call.status !== "ringing") return { ok: false };
  await deleteChatCall(chatId);
  await Promise.all(clearUserCalls([call.fromUserId, call.toUserId]));
  return { ok: true };
}
