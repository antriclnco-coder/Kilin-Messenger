import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { chatById, companionOf, memberIdsOf, userById } from "@/lib/rows";
import { SUPPORT_USER_ID } from "@/lib/support";

/*
  Сигналинг звонков (WebRTC). Транспорт — опрос REST-роута /api/calls:
  offer/answer/ICE-кандидаты лежат в памяти процесса с TTL (звонок без
  движения протухает сам) и забираются клиентами раз в секунду. В базу
  звонки не пишутся: они живут минуты, а перезапуск службы всё равно
  обрывает разговор.

  Ключи:
    call-chat:<chatId>        — состояние звонка в чате (offer/answer/status)
    call-user:<userId>        — указатель «в каком чате у меня звонок»
    call-ice:<chatId>:<role>  — ICE-кандидаты, ждущие роль (from|to)
    call-seen:<chatId>:<role> — когда роль последний раз опрашивала сервер

  По call-seen видно, что собеседник пропал (закрыл вкладку, потерял сеть):
  такой звонок завершается сам и не держит линию «занятой».

  Опрос остаётся основным транспортом, но на своём сервере (один процесс)
  каждое изменение звонка ещё и будит поток /api/events у участников
  событием «call» — приложение опрашивает сразу, а не через секунду-две.
*/

const TTL_SECONDS = 120; // звонок целиком исчезает через 2 минуты тишины
const RING_MS = 45_000; // сколько звонит без ответа, потом — «нет ответа»
// Столько без опроса — сторона считается пропавшей. Пока звонит, пропавший
// звонящий должен быстро перестать звонить. В разговоре — дольше: звук идёт
// напрямую или через TURN, и смена сети (Wi-Fi → LTE) не должна рвать звонок
// из-за того, что пара запросов опроса не дошла.
const STALE_RINGING_MS = 25_000;
const STALE_ACTIVE_MS = 45_000;
const MAX_ICE_QUEUE = 200;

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
  // Никто не ответил за RING_MS.
  unanswered?: boolean;
  // Принимающий просит звонящего перезапустить соединение (у него сменилась
  // сеть, а offer с ICE restart умеет слать только звонящий). Растёт на 1.
  restartSeq?: number;
  updatedAt: number;
};

/* ----- Сигналы для потока /api/events ----- */

// На globalThis: Next может загрузить модуль несколькими копиями (по одной
// на бандл роута), а слушатели /api/events и запись /api/calls должны
// видеть одну шину.
const callGlobal = globalThis as typeof globalThis & { __kilinCallBus?: EventEmitter };
const callBus = (callGlobal.__kilinCallBus ??= (() => {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  return emitter;
})());

export function onCallChange(userId: string, listener: () => void): () => void {
  callBus.on(`user:${userId}`, listener);
  return () => callBus.off(`user:${userId}`, listener);
}

function notifyCall(...userIds: string[]): void {
  for (const id of new Set(userIds)) callBus.emit(`user:${id}`);
}

/* ----- Хранилище: ключи с TTL в памяти процесса ----- */

type LocalEntry = { v: unknown; exp: number };
const kvGlobal = globalThis as typeof globalThis & { __kilinCallKv?: Map<string, LocalEntry> };
const kv: Map<string, LocalEntry> = (kvGlobal.__kilinCallKv ??= new Map());

function live(key: string): LocalEntry | null {
  const entry = kv.get(key);
  if (!entry) return null;
  if (entry.exp <= Date.now()) {
    kv.delete(key);
    return null;
  }
  return entry;
}

function sweep(): void {
  const now = Date.now();
  for (const [key, entry] of kv) if (entry.exp <= now) kv.delete(key);
}

async function kvGet<T>(key: string): Promise<T | null> {
  return (live(key)?.v as T | undefined) ?? null;
}

async function kvSet(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  if (kv.size > 1000) sweep();
  kv.set(key, { v: value, exp: Date.now() + ttlSeconds * 1000 });
}

async function kvDel(keys: string[]): Promise<void> {
  for (const key of keys) kv.delete(key);
}

async function kvExpire(keys: string[], ttlSeconds: number): Promise<void> {
  for (const key of keys) {
    const entry = live(key);
    if (entry) entry.exp = Date.now() + ttlSeconds * 1000;
  }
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
  const chat = chatById(chatId);
  const members = chat ? memberIdsOf(chatId) : [];
  if (!chat || !members.includes(fromUserId)) return { ok: false, reason: "Чат не найден" };
  const toUserId = companionOf(chatId, fromUserId);
  if (chat.kind !== "dm" || members.length !== 2 || !toUserId || toUserId === SUPPORT_USER_ID) {
    return { ok: false, reason: "Звонить можно только в личном чате" };
  }
  if (userById(toUserId)?.isBot) return { ok: false, reason: "Боту позвонить нельзя" };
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
async function endChatCall(
  call: CallState,
  endedBy: CallRole,
  { lost = false, unanswered = false }: { lost?: boolean; unanswered?: boolean } = {},
): Promise<CallState> {
  const ended: CallState = { ...call, status: "ended", endedBy, lost, unanswered, updatedAt: Date.now() };
  await kvSet(chatKey(call.chatId), ended, 30);
  await clearCallKeys(call);
  notifyCall(call.fromUserId, call.toUserId);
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
  const limit = call.status === "ringing" ? STALE_RINGING_MS : STALE_ACTIVE_MS;
  const now = Date.now();
  for (const role of roles) {
    const seen = (await kvGet<number>(seenKey(call.chatId, role))) ?? call.updatedAt;
    if (now - seen > limit) return role;
  }
  return null;
}

// Опрос стороны звонка: отмечаем «я на связи», продлеваем ключи и
// закрываем звонок, если собеседник пропал.
export async function heartbeat(call: CallState, role: CallRole): Promise<CallState> {
  if (call.status === "ended") return call;
  await kvSet(seenKey(call.chatId, role), Date.now(), TTL_SECONDS);
  // Никто не взял трубку — звонок заканчивается сам, а не звонит вечно.
  // endedBy «from»: у старых сборок звонящего это «Звонок завершён»,
  // а не «Звонок отклонён».
  if (call.status === "ringing" && Date.now() - call.updatedAt > RING_MS) {
    return endChatCall(call, "from", { unanswered: true });
  }
  const stale = await staleRole(call);
  if (stale) return endChatCall(call, stale, { lost: true });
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
export async function pushIce(call: CallState, forRole: CallRole, candidate: unknown): Promise<void> {
  const key = iceKey(call.chatId, forRole);
  const list = (await kvGet<unknown[]>(key)) ?? [];
  await kvSet(key, [...list, candidate].slice(-MAX_ICE_QUEUE), TTL_SECONDS);
  notifyCall(forRole === "from" ? call.fromUserId : call.toUserId);
}

export async function drainIce(chatId: string, role: CallRole): Promise<unknown[]> {
  // Забрать и удалить — без await между ними: новый кандидат не потеряется.
  const key = iceKey(chatId, role);
  const list = (live(key)?.v as unknown[] | undefined) ?? [];
  kv.delete(key);
  return list;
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
  notifyCall(toUserId);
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
  notifyCall(call.fromUserId);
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
  notifyCall(call.toUserId);
  return { ok: true, rev };
}

// Принимающий потерял связь (сменил сеть) и просит звонящего прислать
// новый offer с ICE restart. Сам он перезапустить соединение не может:
// offer в разговоре шлёт только звонящий.
export async function requestRestart(chatId: string, userId: string): Promise<{ ok: boolean }> {
  const call = await getChatCall(chatId);
  if (!call || call.toUserId !== userId || call.status !== "active") return { ok: false };
  await setChatCall({ ...call, restartSeq: (call.restartSeq ?? 0) + 1 });
  notifyCall(call.fromUserId);
  return { ok: true };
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
