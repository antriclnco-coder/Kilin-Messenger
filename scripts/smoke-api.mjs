#!/usr/bin/env node
/*
  Смоук-тест API Kilin: живые запросы к ЛОКАЛЬНОМУ серверу по главным
  сценариям — вход, чаты, блокировка, пересылка, звонки, вложения, бот.
  Заводит временных пользователей и в конце удаляет их.

    npm run build && BOT_SECRET=test PORT=3100 npm start   # в одном терминале
    BASE_URL=http://127.0.0.1:3100 BOT_SECRET=test npm run smoke

  Только для локального сервера: на рабочем он насоздавал бы аккаунтов.
  BOT_SECRET — необязательно (без него проверка бота пропускается).
  TURN_SECRET — тот же, что у сервера: проверяется подпись временного
  логина TURN (без него — только то, что логин выдан).
*/

import { createHmac, randomBytes } from "node:crypto";

const BASE_URL = (process.env.BASE_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const BOT_SECRET = process.env.BOT_SECRET ?? "";
const TURN_SECRET = process.env.TURN_SECRET ?? "";

const host = new URL(BASE_URL).hostname;
if (!["127.0.0.1", "localhost", "::1"].includes(host) && !process.argv.includes("--force")) {
  console.error(`Смоук-тест создаёт аккаунты — запускайте его на локальном сервере, а не на ${host}.`);
  process.exit(2);
}

let passed = 0;
const failures = [];

function check(name, condition, details = "") {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(name);
    console.log(`  ✗ ${name}${details ? ` — ${details}` : ""}`);
  }
}

// Адрес для ограничений по IP: у каждой регистрации свой, иначе повторный
// запуск за час упрётся в лимит «5 аккаунтов в час с адреса».
const fakeIp = () => `10.${[1, 2, 3].map(() => Math.floor(Math.random() * 250) + 1).join(".")}`;

async function call(method, path, { token, body, headers = {} } = {}) {
  const response = await fetch(BASE_URL + path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // Не JSON (файл вложения) — хватит статуса и заголовков.
  }
  return { status: response.status, json, headers: response.headers };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Открывает поток /api/events, после «ready» выполняет trigger и ждёт
// событие name. true — пришло вовремя.
async function waitForEvent(token, name, trigger, timeoutMs = 4000) {
  const controller = new AbortController();
  const response = await fetch(BASE_URL + "/api/events", {
    headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" },
    signal: controller.signal,
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const deadline = Date.now() + timeoutMs;
  let buffer = "";
  let triggered = false;
  try {
    while (Date.now() < deadline) {
      const chunk = await Promise.race([reader.read(), sleep(deadline - Date.now()).then(() => ({ done: true }))]);
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      if (!triggered && buffer.includes("event: ready")) {
        triggered = true;
        buffer = "";
        await trigger();
      }
      if (triggered && buffer.includes(`event: ${name}`)) return true;
    }
    return false;
  } finally {
    controller.abort();
  }
}

async function newUser(label) {
  const email = `smoke-${label}-${randomBytes(4).toString("hex")}@example.test`;
  const password = `pw-${randomBytes(8).toString("hex")}`;
  const signup = await call("POST", "/api/auth/signup", {
    body: { email, password },
    headers: { "X-Forwarded-For": fakeIp() },
  });
  if (signup.status !== 200 || !signup.json?.session) {
    throw new Error(`регистрация ${label}: ${signup.status} ${JSON.stringify(signup.json)}`);
  }
  const username = `sm_${label}_${randomBytes(3).toString("hex")}`;
  const token = signup.json.session;
  const identity = await call("POST", "/api/auth/username", {
    token,
    body: { username, firstName: `Smoke ${label}`, lastName: "" },
  });
  if (identity.status !== 200) throw new Error(`логин ${label}: ${identity.status} ${JSON.stringify(identity.json)}`);
  return { email, password, username, token };
}

const PNG_1x1 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const SVG = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64");


async function botCall(token, method, params = {}) {
  const response = await fetch(`${BASE_URL}/bot/${encodeURIComponent(token)}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  return { status: response.status, json: await response.json().catch(() => null) };
}

// Ждёт в ленте чата чужое сообщение, подходящее под условие. По умолчанию
// найденное «съедается»: следующий вызов ищет уже более новое, а не то же самое.
const consumedMessages = new Set();
async function waitForMessage(token, chatId, predicate, { timeoutMs = 4000, consume = true } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const feed = await call("GET", `/api/chats/${encodeURIComponent(chatId)}/messages`, { token });
    const found = (feed.json?.messages ?? []).filter((m) => !m.isOwn && !(consume && consumedMessages.has(m.id))).find(predicate);
    if (found) {
      if (consume) consumedMessages.add(found.id);
      return found;
    }
    await sleep(150);
  }
  return null;
}

async function main() {
  console.log(`Смоук-тест API: ${BASE_URL}\n`);

  console.log("Сервер");
  const health = await call("GET", "/api/health");
  check("GET /api/health отвечает ok", health.status === 200 && health.json?.ok === true, `статус ${health.status}`);

  console.log("\nВход и регистрация");
  const badType = await call("POST", "/api/auth/signup", { body: { email: 42, password: ["x"] }, headers: { "X-Forwarded-For": fakeIp() } });
  check("поля не той формы — 400, а не падение", badType.status === 400, `статус ${badType.status}`);
  const longPassword = await call("POST", "/api/auth/signup", {
    body: { email: `smoke-long-${randomBytes(3).toString("hex")}@example.test`, password: "x".repeat(300) },
    headers: { "X-Forwarded-For": fakeIp() },
  });
  check("пароль длиннее 256 символов не принимается", longPassword.status === 400, `статус ${longPassword.status}`);
  const noAuth = await call("GET", "/api/chats");
  check("без токена — 401", noAuth.status === 401, `статус ${noAuth.status}`);

  const alice = await newUser("a");
  const bob = await newUser("b");
  // Дополнительные временные пользователи — удаляются в конце вместе с Алисой и Бобом.
  const extraUsers = [];
  const wrong = await call("POST", "/api/auth/signin", { body: { email: alice.email, password: "неверный-пароль" } });
  check("неверный пароль — 401", wrong.status === 401, `статус ${wrong.status}`);
  const signin = await call("POST", "/api/auth/signin", { body: { email: alice.email, password: alice.password } });
  check("вход с верным паролем", signin.status === 200 && typeof signin.json?.session === "string", `статус ${signin.status}`);

  console.log("\nЧаты");
  const list = await call("GET", "/api/chats", { token: alice.token });
  const chats = list.json?.chats ?? [];
  const kilinChat = chats.find((c) => c.kind === "dm" && c.name === "support");
  const savedChat = chats.find((c) => c.kind === "saved");
  check("у нового пользователя есть чат с Kilin", Boolean(kilinChat));
  check("и «Избранное»", Boolean(savedChat));
  check("старым сборкам «Системные уведомления» не отдаются", !chats.some((c) => c.kind === "system"));

  // «Новый вход» пишется после ответа на вход — ждём его до 3 секунд.
  let systemChat = null;
  let notices = [];
  for (let attempt = 0; attempt < 15; attempt++) {
    const withSystem = await call("GET", "/api/chats?system=1", { token: alice.token });
    systemChat = (withSystem.json?.chats ?? []).find((c) => c.kind === "system") ?? null;
    if (systemChat) {
      const feed = await call("GET", `/api/chats/${encodeURIComponent(systemChat.id)}/messages`, { token: alice.token });
      notices = feed.json?.messages ?? [];
      if (notices.some((m) => m.text.startsWith("Новый вход"))) break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  check("с ?system=1 есть «Системные уведомления»", systemChat?.id?.startsWith("sys:") === true);
  check("в них приветствие и «Новый вход»", notices.length >= 2 && notices.some((m) => m.text.startsWith("Новый вход")) && notices.every((m) => m.sender === "system" && !m.isOwn));
  // Язык сеанса: вход с Accept-Language: uk пишет уведомление по-украински.
  if (systemChat) {
    await call("POST", "/api/auth/signin", {
      body: { email: alice.email, password: alice.password },
      headers: { "Accept-Language": "uk-UA,uk;q=0.9,en;q=0.5" },
    });
    let ukrainian = false;
    for (let attempt = 0; attempt < 15 && !ukrainian; attempt++) {
      const feed = await call("GET", `/api/chats/${encodeURIComponent(systemChat.id)}/messages`, { token: alice.token });
      ukrainian = (feed.json?.messages ?? []).some((m) => m.text.startsWith("Новий вхід в акаунт"));
      if (!ukrainian) await sleep(200);
    }
    check("уведомление о входе — на языке из Accept-Language", ukrainian);
  }
  if (systemChat) {
    const write = await call("POST", `/api/chats/${encodeURIComponent(systemChat.id)}/messages`, { token: alice.token, body: { text: "можно?" } });
    check("писать в «Системные уведомления» нельзя", write.status === 400, `статус ${write.status}`);
    const drop = await call("POST", `/api/chats/${encodeURIComponent(systemChat.id)}/messages/${notices[0]?.id}/delete`, { token: alice.token });
    check("уведомление можно удалить", drop.status === 200, `статус ${drop.status}`);
    const foreign = await call("GET", `/api/chats/${encodeURIComponent(systemChat.id)}/messages`, { token: bob.token });
    check("чужие уведомления не видны", foreign.status === 404, `статус ${foreign.status}`);
  }

  const dm = await call("POST", "/api/chats", { token: alice.token, body: { username: bob.username } });
  const dmId = dm.json?.chatId;
  check("личный чат создаётся", dm.status === 200 && typeof dmId === "string", `статус ${dm.status}`);
  const segment = (id) => encodeURIComponent(id);

  const sent = await call("POST", `/api/chats/${segment(dmId)}/messages`, {
    token: alice.token,
    body: { text: "Привет из смоук-теста", clientId: `smoke-${randomBytes(6).toString("hex")}` },
  });
  check("сообщение отправляется", sent.status === 200 && typeof sent.json?.id === "string", `статус ${sent.status}`);
  const bobChats = await call("GET", "/api/chats", { token: bob.token });
  const bobDm = (bobChats.json?.chats ?? []).find((c) => c.id === dmId);
  check("получатель видит чат с непрочитанным", bobDm?.unread === 1, JSON.stringify(bobDm?.unread));

  // Облегчённая лента (`compact=1`): фото-аватарки отправителей не шлются в каждом сообщении,
  // приложение берёт их из списка участников; без параметра всё по-старому.
  const avatarSet = await call("POST", "/api/profile", { token: alice.token, body: { avatar: PNG_1x1 } });
  const fullFeed = await call("GET", `/api/chats/${segment(dmId)}/messages`, { token: bob.token });
  const slimFeed = await call("GET", `/api/chats/${segment(dmId)}/messages?compact=1`, { token: bob.token });
  const fullMessage = (fullFeed.json?.messages ?? []).find((m) => m.id === sent.json?.id);
  const slimMessage = (slimFeed.json?.messages ?? []).find((m) => m.id === sent.json?.id);
  check(
    "compact=1: сообщения без фото-аватарок, без параметра — с ними",
    avatarSet.status === 200 && fullMessage?.senderAvatar === PNG_1x1 && slimMessage && slimMessage.senderAvatar === null,
    `профиль ${avatarSet.status}, полная ${String(fullMessage?.senderAvatar).slice(0, 20)}, compact ${String(slimMessage?.senderAvatar).slice(0, 20)}`,
  );

  const note = await call("POST", `/api/chats/${segment(savedChat.id)}/messages`, {
    token: alice.token,
    body: { text: "Заметка для пересылки" },
  });
  check("сообщение в «Избранное»", note.status === 200);

  console.log("\nБлокировка");
  const block = await call("POST", "/api/block", { token: bob.token, body: { username: alice.username } });
  check("блокировка ставится", block.status === 200, `статус ${block.status}`);
  const blockedSend = await call("POST", `/api/chats/${segment(dmId)}/messages`, { token: alice.token, body: { text: "Ты меня слышишь?" } });
  check("заблокированный не может написать", blockedSend.status === 400, `статус ${blockedSend.status}`);
  const blockedForward = await call("POST", `/api/chats/${segment(savedChat.id)}/messages/${note.json?.id}/forward`, {
    token: alice.token,
    body: { chatId: dmId },
  });
  check("и не может обойти блокировку пересылкой", blockedForward.status === 400, `статус ${blockedForward.status}`);
  await call("DELETE", "/api/block", { token: bob.token, body: { username: alice.username } });
  const forward = await call("POST", `/api/chats/${segment(savedChat.id)}/messages/${note.json?.id}/forward`, {
    token: alice.token,
    body: { chatId: dmId },
  });
  check("после разблокировки пересылка работает", forward.status === 200, `статус ${forward.status}`);

  console.log("\nВложения");
  const photo = await call("POST", `/api/chats/${segment(dmId)}/messages`, {
    token: alice.token,
    body: { text: "", attachment: { kind: "image", dataUrl: PNG_1x1, name: "dot.png", width: 1, height: 1 } },
  });
  check("фото принимается", photo.status === 200, `статус ${photo.status}`);
  const media = await call("GET", `/api/chats/${segment(dmId)}/messages/${photo.json?.id}/media`, { token: bob.token });
  check("файл отдаётся участнику", media.status === 200 && media.headers.get("content-type") === "image/png", `статус ${media.status}`);
  check("с nosniff и песочницей CSP", media.headers.get("x-content-type-options") === "nosniff" && (media.headers.get("content-security-policy") ?? "").includes("sandbox"));
  const forged = await call("GET", `/api/chats/${segment(dmId)}/messages/${photo.json?.id}/media`, { token: "0".repeat(64) });
  check("с чужим токеном файл не отдаётся", forged.status === 401, `статус ${forged.status}`);
  const svg = await call("POST", `/api/chats/${segment(dmId)}/messages`, {
    token: alice.token,
    body: { text: "", attachment: { kind: "image", dataUrl: SVG, name: "x.svg" } },
  });
  check("SVG не принимается", svg.status === 400, `статус ${svg.status}`);
  const VIDEO = "data:video/mp4;base64," + Buffer.from("kilin-round").toString("base64");
  const round = await call("POST", `/api/chats/${segment(dmId)}/messages`, {
    token: alice.token,
    body: { text: "", attachment: { kind: "video", dataUrl: VIDEO, name: "round.mp4", width: 480, height: 480, round: true } },
  });
  check("кружок принимается", round.status === 200, `статус ${round.status}`);
  const roundPhoto = await call("POST", `/api/chats/${segment(dmId)}/messages`, {
    token: alice.token,
    body: { text: "", attachment: { kind: "image", dataUrl: PNG_1x1, name: "dot.png", round: true } },
  });
  const withRound = await call("GET", `/api/chats/${segment(dmId)}/messages`, { token: bob.token });
  const roundView = withRound.json?.messages?.find((m) => m.id === round.json?.id)?.attachment;
  const roundPhotoView = withRound.json?.messages?.find((m) => m.id === roundPhoto.json?.id)?.attachment;
  check("у кружка в ленте round: true", roundView?.kind === "video" && roundView?.round === true, JSON.stringify(roundView));
  check("у фото round не бывает", roundPhotoView && roundPhotoView.round === undefined, JSON.stringify(roundPhotoView));

  console.log("\nЗвонки");
  const offer = { type: "offer", sdp: "v=0" };
  const callKilin = await call("POST", "/api/calls", { token: alice.token, body: { action: "start", chatId: kilinChat.id, sdp: offer } });
  check("Kilin не звонят", callKilin.status === 409, `статус ${callKilin.status}`);
  const callSaved = await call("POST", "/api/calls", { token: alice.token, body: { action: "start", chatId: savedChat.id, sdp: offer } });
  check("в «Избранное» не звонят", callSaved.status === 409, `статус ${callSaved.status}`);
  const callDm = await call("POST", "/api/calls", { token: alice.token, body: { action: "start", chatId: dmId, sdp: offer } });
  check("в личном чате звонок начинается", callDm.status === 200 && callDm.json?.call?.id, `статус ${callDm.status}`);
  const incoming = await call("GET", "/api/calls", { token: bob.token });
  check("собеседник видит входящий", incoming.json?.call?.status === "ringing" && incoming.json?.call?.role === "to");
  await call("POST", "/api/calls", { token: alice.token, body: { action: "cancel", chatId: dmId } });
  const afterCancel = await call("GET", `/api/calls?chatId=${segment(dmId)}`, { token: bob.token });
  check("после отмены звонок завершён", afterCancel.json?.call?.status === "ended", JSON.stringify(afterCancel.json?.call?.status));

  const ice = await call("GET", "/api/calls/ice-servers", { token: alice.token });
  const servers = ice.json?.iceServers ?? [];
  const urls = servers.flatMap((server) => (Array.isArray(server.urls) ? server.urls : [server.urls]));
  check("STUN — с нашего сервера", urls.includes("stun:127.0.0.1:3478"), JSON.stringify(urls));
  check("старого чужого openrelay больше нет", !urls.some((url) => url.includes("openrelay")));
  const relay = servers.find((server) => [server.urls].flat().some((url) => url.startsWith("turn:127.0.0.1")));
  const [expires, owner] = String(relay?.username ?? "").split(":");
  const bobIce = await call("GET", "/api/calls/ice-servers", { token: bob.token });
  const bobRelay = (bobIce.json?.iceServers ?? []).find((server) => [server.urls].flat().some((url) => url.startsWith("turn:")));
  check(
    "TURN — временный логин у каждого свой",
    Number(expires) > Date.now() / 1000 && owner && bobRelay?.username && bobRelay.username.split(":")[1] !== owner,
    `${relay?.username} / ${bobRelay?.username}`,
  );
  if (TURN_SECRET && relay) {
    const expected = createHmac("sha1", TURN_SECRET).update(relay.username).digest("base64");
    check("пароль TURN подписан секретом coturn", relay.credential === expected);
  }

  const rang = await waitForEvent(bob.token, "call", async () => {
    await call("POST", "/api/calls", { token: alice.token, body: { action: "start", chatId: dmId, sdp: offer } });
  });
  check("о входящем звонке поток сообщает сразу", rang);
  const badAnswer = await call("POST", "/api/calls", { token: bob.token, body: { action: "answer", chatId: dmId, sdp: { type: "offer", sdp: "v=0" }, rev: 0 } });
  check("offer вместо answer не принимается", badAnswer.status === 400, `статус ${badAnswer.status}`);
  const answered = await call("POST", "/api/calls", { token: bob.token, body: { action: "answer", chatId: dmId, sdp: { type: "answer", sdp: "v=0" }, rev: 0 } });
  check("собеседник отвечает", answered.status === 200, `статус ${answered.status}`);
  const badIce = await call("POST", "/api/calls", { token: bob.token, body: { action: "ice", chatId: dmId, candidate: { candidate: 42 } } });
  check("кривой ICE-кандидат — 400", badIce.status === 400, `статус ${badIce.status}`);
  await call("POST", "/api/calls", {
    token: bob.token,
    body: { action: "ice", chatId: dmId, candidate: { candidate: "candidate:1 1 udp 1 1.2.3.4 5 typ host", sdpMid: "0", sdpMLineIndex: 0, extra: "x".repeat(10) } },
  });
  const restart = await call("POST", "/api/calls", { token: bob.token, body: { action: "restart", chatId: dmId } });
  check("принимающий просит перезапустить связь", restart.status === 200, `статус ${restart.status}`);
  const callerView = await call("GET", `/api/calls?chatId=${segment(dmId)}`, { token: alice.token });
  check("звонящий видит ответ", callerView.json?.call?.status === "active" && callerView.json?.call?.answer?.type === "answer");
  check("звонящий видит просьбу о перезапуске", callerView.json?.call?.restartSeq === 1, JSON.stringify(callerView.json?.call?.restartSeq));
  const got = callerView.json?.ice ?? [];
  check("кандидат дошёл без лишних полей", got.length === 1 && got[0].sdpMid === "0" && !("extra" in got[0]), JSON.stringify(got));
  const callerRestart = await call("POST", "/api/calls", { token: alice.token, body: { action: "restart", chatId: dmId } });
  check("просить перезапуск может только принимающий", callerRestart.status === 409, `статус ${callerRestart.status}`);
  await call("POST", "/api/calls", { token: alice.token, body: { action: "end", chatId: dmId } });
  const afterEnd = await call("GET", `/api/calls?chatId=${segment(dmId)}`, { token: bob.token });
  check("после «end» звонок завершён у обоих", afterEnd.json?.call?.status === "ended");

  console.log("\nПереписка");
  const chatPath = `/api/chats/${segment(dmId)}`;
  const firstId = sent.json?.id;
  const edit = await call("POST", `${chatPath}/messages/${firstId}/edit`, { token: alice.token, body: { text: "Привет, исправлено" } });
  check("своё сообщение правится", edit.status === 200, `статус ${edit.status}`);
  const foreignEdit = await call("POST", `${chatPath}/messages/${firstId}/edit`, { token: bob.token, body: { text: "чужое" } });
  check("чужое — нет", foreignEdit.status === 400, `статус ${foreignEdit.status}`);
  await call("POST", `${chatPath}/messages/${firstId}/reactions`, { token: bob.token, body: { emoji: "🔥" } });
  const reply = await call("POST", `${chatPath}/messages`, { token: bob.token, body: { text: "Ответ", replyTo: firstId } });
  const clientId = `smoke-${randomBytes(6).toString("hex")}`;
  const once = await call("POST", `${chatPath}/messages`, { token: bob.token, body: { text: "Один раз", clientId } });
  const twice = await call("POST", `${chatPath}/messages`, { token: bob.token, body: { text: "Один раз", clientId } });
  check("повтор с тем же clientId не создаёт дубль", once.json?.id && once.json.id === twice.json?.id);
  await call("POST", `${chatPath}/messages/${firstId}/pin`, { token: bob.token, body: { pinned: true } });
  const aliceFeed = (await call("GET", `${chatPath}/messages?read=1`, { token: alice.token })).json;
  const first = aliceFeed?.messages?.find((m) => m.id === firstId);
  check("правка и реакция видны", first?.text === "Привет, исправлено" && first.edited && first.reactions?.[0]?.emoji === "🔥");
  check("ответ-цитата", aliceFeed?.messages?.find((m) => m.id === reply.json?.id)?.reply?.id === firstId);
  check("закреп", aliceFeed?.pinned?.[0]?.id === firstId);
  const bobFeed = (await call("GET", `${chatPath}/messages?read=1`, { token: bob.token })).json;
  check("прочитанное собеседником помечено", bobFeed?.messages?.find((m) => m.id === reply.json?.id)?.read === true);
  const toggled = await call("POST", `${chatPath}/messages/${firstId}/reactions`, { token: bob.token, body: { emoji: "🔥" } });
  const noReaction = (await call("GET", `${chatPath}/messages`, { token: bob.token })).json?.messages?.find((m) => m.id === firstId);
  check("повторная реакция снимается", toggled.status === 200 && noReaction?.reactions?.length === 0);
  const aliceUnread = (await call("GET", "/api/chats", { token: alice.token })).json?.chats?.find((c) => c.id === dmId);
  check("после read=1 непрочитанных нет", aliceUnread?.unread === 0, `unread ${aliceUnread?.unread}`);

  const albumId = `album${randomBytes(6).toString("hex")}`;
  const a1 = await call("POST", `${chatPath}/messages`, { token: alice.token, body: { text: "", albumId, attachment: { kind: "image", dataUrl: PNG_1x1, name: "1.png" } } });
  await call("POST", `${chatPath}/messages`, { token: alice.token, body: { text: "", albumId, attachment: { kind: "image", dataUrl: PNG_1x1, name: "2.png" } } });
  const dropAlbum = await call("POST", `${chatPath}/messages/${a1.json?.id}/delete`, { token: alice.token });
  const afterAlbum = (await call("GET", `${chatPath}/messages`, { token: alice.token })).json?.messages ?? [];
  check("удаление фото убирает весь альбом", dropAlbum.status === 200 && !afterAlbum.some((m) => m.albumId === albumId));
  const foreignDelete = await call("POST", `${chatPath}/messages/${reply.json?.id}/delete`, { token: alice.token });
  check("чужое не удалить", foreignDelete.status === 400, `статус ${foreignDelete.status}`);

  const later = await call("POST", `${chatPath}/messages`, { token: alice.token, body: { text: "Отложенное", sendAt: Date.now() + 3_600_000 } });
  check("отложенное принимается", later.status === 200 && typeof later.json?.scheduledId === "string", `статус ${later.status}`);
  const cancel = await call("POST", `${chatPath}/messages`, { token: alice.token, body: { text: "Отменю", sendAt: Date.now() + 3_600_000 } });
  const cancelled = await call("DELETE", `${chatPath}/scheduled/${cancel.json?.scheduledId}`, { token: alice.token });
  const listed = (await call("GET", `${chatPath}/messages`, { token: alice.token })).json?.scheduled ?? [];
  check("отменённое исчезает, другое остаётся", cancelled.status === 200 && listed.length === 1 && listed[0].id === later.json?.scheduledId);
  const now = await call("POST", `${chatPath}/scheduled/${later.json?.scheduledId}`, { token: alice.token, body: { action: "sendNow" } });
  const delivered = (await call("GET", `${chatPath}/messages`, { token: bob.token })).json;
  check("«отправить сейчас» доставляет", now.status === 200 && delivered?.messages?.some((m) => m.text === "Отложенное") && (delivered.scheduled ?? []).length === 0);

  const found = (await call("GET", `${chatPath}/search?q=${encodeURIComponent("ИСПРАВЛЕНО")}`, { token: bob.token })).json?.results ?? [];
  check("поиск по чату без учёта регистра", found.length === 1 && found[0].id === firstId, JSON.stringify(found));
  const mute = await call("POST", chatPath, { token: bob.token, body: { action: "mute" } });
  const pinChat = await call("POST", chatPath, { token: bob.token, body: { action: "pin" } });
  const folders = await call("PUT", "/api/folders", { token: bob.token, body: { folders: [{ name: "Друзья", chatIds: [dmId, "чужой"] }] } });
  const bobList = (await call("GET", "/api/chats", { token: bob.token })).json;
  const bobChat = bobList?.chats?.find((c) => c.id === dmId);
  check("без звука и закреплён", mute.status === 200 && pinChat.status === 200 && bobChat?.muted === true && bobChat.pinned === true && bobList.chats[0].id === dmId);
  check("папка — только со своими чатами", folders.status === 200 && JSON.stringify(bobList?.folders?.[0]?.chatIds) === JSON.stringify([dmId]));

  console.log("\nГруппы");
  const group = await call("POST", "/api/chats", { token: alice.token, body: { title: "Смоук-группа", members: [bob.username] } });
  const groupPath = `/api/chats/${segment(group.json?.chatId ?? "")}`;
  const info = (await call("GET", groupPath, { token: alice.token })).json?.chat;
  check("группа создаётся, создатель — админ", info?.kind === "group" && info.isAdmin && info.membersCount === 2);
  const missing = await call("POST", groupPath, { token: alice.token, body: { action: "addMembers", usernames: ["нет_такого_человека"] } });
  check("несуществующего не добавить", missing.status === 400, `статус ${missing.status}`);
  const notAdmin = await call("POST", groupPath, { token: bob.token, body: { action: "update", title: "Захват" } });
  check("не админ не меняет название", notAdmin.status === 400 || notAdmin.status === 403, `статус ${notAdmin.status}`);
  await call("POST", `${groupPath}/messages`, { token: bob.token, body: { text: "Привет группе" } });
  const aliceGroup = (await call("GET", "/api/chats", { token: alice.token })).json?.chats?.find((c) => c.id === group.json?.chatId);
  check("в группе непрочитанное у Алисы", aliceGroup?.unread === 1 && aliceGroup.membersCount === 2);
  const leave = await call("POST", groupPath, { token: alice.token, body: { action: "leave" } });
  const bobInfo = (await call("GET", groupPath, { token: bob.token })).json?.chat;
  check("ушёл последний админ — права у оставшегося", leave.status === 200 && bobInfo?.isAdmin === true && bobInfo.membersCount === 1);
  await call("POST", groupPath, { token: bob.token, body: { action: "leave" } });
  const gone = await call("GET", groupPath, { token: bob.token });
  check("опустевшая группа удаляется", gone.status === 404, `статус ${gone.status}`);

  console.log("\nКонтакты и профиль");
  const contact = await call("POST", "/api/contacts", { token: alice.token, body: { username: bob.username } });
  const contacts = (await call("GET", "/api/contacts", { token: alice.token })).json?.contacts ?? [];
  check("контакт добавляется", contact.status === 200 && contacts.some((c) => c.username === bob.username));
  const profile = await call("POST", "/api/profile", { token: bob.token, body: { firstName: "Боб", bio: "Смоук" } });
  const badColor = await call("POST", "/api/profile", { token: bob.token, body: { color: "#123456", firstName: "Не должно" } });
  const bobProfile = (await call("GET", `/api/profile/${bob.username}`, { token: alice.token })).json?.profile;
  check("профиль меняется целиком или никак", profile.status === 200 && badColor.status === 400 && bobProfile?.firstName === "Боб" && bobProfile.bio === "Смоук");
  const people = (await call("GET", `/api/users/search?q=${bob.username.slice(0, 5)}`, { token: alice.token })).json?.users ?? [];
  check("поиск людей по началу логина", people.some((u) => u.username === bob.username));
  const sessions = (await call("GET", "/api/auth/sessions", { token: alice.token })).json?.sessions ?? [];
  check("сеансы: текущий первым", sessions.length >= 2 && sessions[0].current === true);

  console.log("\nГруппы: приглашения, ссылки, упоминания, «кто прочитал», поиск");
  const dana = await newUser("d");
  extraUsers.push(dana);
  const badPolicy = await call("POST", "/api/profile", { token: bob.token, body: { groupInvites: "друзья" } });
  const nobody = await call("POST", "/api/profile", { token: bob.token, body: { groupInvites: "nobody" } });
  const bobOwn = (await call("GET", "/api/profile", { token: bob.token })).json?.profile;
  check("настройка «кто добавляет в группы» сохраняется", badPolicy.status === 400 && nobody.status === 200 && bobOwn?.groupInvites === "nobody");
  const g2 = await call("POST", "/api/chats", { token: alice.token, body: { title: "Смоук-2", members: [bob.username] } });
  const g2Id = g2.json?.chatId;
  const g2Path = `/api/chats/${segment(g2Id ?? "")}`;
  const g2Info = (await call("GET", g2Path, { token: alice.token })).json?.chat;
  check("запретивший приглашения в группу не попадает", g2.status === 200 && g2.json?.skipped?.includes(bob.username) && g2Info?.membersCount === 1, JSON.stringify(g2.json));
  await call("POST", "/api/profile", { token: bob.token, body: { groupInvites: "contacts" } });
  const notContact = await call("POST", g2Path, { token: alice.token, body: { action: "addMembers", usernames: [bob.username] } });
  check("«только контакты»: чужой не добавит", notContact.status === 400, `статус ${notContact.status}`);
  await call("POST", "/api/contacts", { token: bob.token, body: { username: alice.username } });
  const asContact = await call("POST", g2Path, { token: alice.token, body: { action: "addMembers", usernames: [bob.username] } });
  check("«только контакты»: контакт добавит", asContact.status === 200 && asContact.json?.added?.includes(bob.username), `статус ${asContact.status}`);
  await call("POST", "/api/block", { token: dana.token, body: { username: alice.username } });
  const blockedAdd = await call("POST", g2Path, { token: alice.token, body: { action: "addMembers", usernames: [dana.username] } });
  check("заблокированный не добавит в группу", blockedAdd.status === 400, `статус ${blockedAdd.status}`);
  await call("DELETE", "/api/block", { token: dana.token, body: { username: alice.username } });

  console.log("\nПриватность: «был(а) в сети», звонки, самоудаление");
  const badSeen = await call("POST", "/api/profile", { token: dana.token, body: { privacy: { lastSeen: "друзья" } } });
  const badTtl = await call("POST", "/api/profile", { token: dana.token, body: { privacy: { accountTtlMonths: 2 } } });
  check("неверные настройки приватности — 400", badSeen.status === 400 && badTtl.status === 400);
  const setPrivacy = await call("POST", "/api/profile", {
    token: dana.token,
    body: { privacy: { lastSeen: "nobody", calls: "nobody", accountTtlMonths: 6 } },
  });
  const danaOwn = (await call("GET", "/api/profile", { token: dana.token })).json?.profile;
  check(
    "настройки приватности сохраняются",
    setPrivacy.status === 200 && danaOwn?.privacy?.lastSeen === "nobody" && danaOwn.privacy.calls === "nobody" && danaOwn.privacy.accountTtlMonths === 6,
    JSON.stringify(danaOwn?.privacy),
  );
  const danaSeen = (await call("GET", `/api/profile/${segment(dana.username)}`, { token: alice.token })).json?.profile;
  check("скрытое время: чужой видит «недавно»", danaSeen?.lastSeenHidden === true && danaSeen.lastSeenAt === null && danaSeen.online === false);
  const danaSelf = (await call("GET", `/api/profile/${segment(dana.username)}`, { token: dana.token })).json?.profile;
  check("своё время видно себе", danaSelf?.lastSeenHidden === false && typeof danaSelf.lastSeenAt === "number");
  const danaDm = (await call("POST", "/api/chats", { token: alice.token, body: { username: dana.username } })).json?.chatId ?? "";
  const noCall = await call("POST", "/api/calls", { token: alice.token, body: { action: "start", chatId: danaDm, sdp: offer } });
  check("«звонить: никто» — звонок не проходит", noCall.status === 409, `статус ${noCall.status}`);
  await call("POST", "/api/profile", { token: dana.token, body: { privacy: { lastSeen: "contacts", calls: "contacts" } } });
  await call("POST", "/api/contacts", { token: dana.token, body: { username: alice.username } });
  const seenAsContact = (await call("GET", `/api/profile/${segment(dana.username)}`, { token: alice.token })).json?.profile;
  check("«только контакты»: контакт видит время", seenAsContact?.lastSeenHidden === false && typeof seenAsContact.lastSeenAt === "number");
  const contactCall = await call("POST", "/api/calls", { token: alice.token, body: { action: "start", chatId: danaDm, sdp: offer } });
  check("«только контакты»: контакт дозвонится", contactCall.status === 200, `статус ${contactCall.status}`);
  await call("POST", "/api/calls", { token: alice.token, body: { action: "cancel", chatId: danaDm } });

  const linkByMember = await call("POST", g2Path, { token: bob.token, body: { action: "inviteLink" } });
  const link = await call("POST", g2Path, { token: alice.token, body: { action: "inviteLink" } });
  const code = link.json?.code ?? "";
  const sameLink = await call("POST", g2Path, { token: alice.token, body: { action: "inviteLink" } });
  check("ссылку-приглашение создаёт только админ", linkByMember.status === 400 && link.status === 200 && code.length >= 8 && sameLink.json?.code === code);
  check("код ссылки виден админу в «О группе»", (await call("GET", g2Path, { token: alice.token })).json?.chat?.inviteCode === code);
  const preview = await call("GET", `/api/invite/${code}`, { token: dana.token });
  check("по ссылке видно, что за группа", preview.status === 200 && preview.json?.invite?.title === "Смоук-2" && preview.json.invite.isMember === false);
  const join = await call("POST", `/api/invite/${code}`, { token: dana.token });
  check("по ссылке можно вступить", join.status === 200 && join.json?.chatId === g2Id);
  const joinPage = await call("GET", `/join/${code}`);
  check("страница ссылки открывает приложение", joinPage.status === 200);
  const reset = await call("POST", g2Path, { token: alice.token, body: { action: "resetInviteLink" } });
  const oldCode = await call("GET", `/api/invite/${code}`, { token: dana.token });
  check("после замены старая ссылка не работает", reset.json?.code && reset.json.code !== code && oldCode.status === 404);

  await call("POST", g2Path, { token: bob.token, body: { action: "mute" } });
  await call("POST", `${g2Path}/messages`, { token: dana.token, body: { text: `@${bob.username.toUpperCase()}, посмотри` } });
  await call("POST", `${g2Path}/messages`, { token: dana.token, body: { text: `@${bob.username}x не ты` } });
  const bobG2 = (await call("GET", "/api/chats", { token: bob.token })).json?.chats?.find((c) => c.id === g2Id);
  check("упоминание @логином считается (и только точное)", bobG2?.mentions === 1 && bobG2.unread === 2, JSON.stringify({ mentions: bobG2?.mentions, unread: bobG2?.unread }));

  const voice = await call("POST", `${g2Path}/typing`, { token: dana.token, body: { kind: "voice" } });
  const badKind = await call("POST", `${g2Path}/typing`, { token: dana.token, body: { kind: "танцует" } });
  const typingFeed = (await call("GET", `${g2Path}/messages?limit=5`, { token: alice.token })).json;
  check(
    "«записывает голосовое» видно другим",
    voice.status === 200 && badKind.status === 400 && typingFeed?.typingActivity?.some((t) => t.username === dana.username && t.kind === "voice") && typingFeed.typing.includes(dana.username),
    JSON.stringify(typingFeed?.typingActivity),
  );
  await call("POST", `${g2Path}/typing`, { token: dana.token, body: { kind: "stop" } });
  const stopped = (await call("GET", `${g2Path}/messages?limit=5`, { token: alice.token })).json;
  check("после «stop» метка снимается", (stopped?.typingActivity ?? []).length === 0, JSON.stringify(stopped?.typingActivity));

  const uniqueWord = `уникум${randomBytes(3).toString("hex")}`;
  const own = await call("POST", `${g2Path}/messages`, { token: alice.token, body: { text: `Кто прочитает — ${uniqueWord.toUpperCase()}` } });
  await call("GET", `${g2Path}/messages?limit=5&read=1`, { token: bob.token });
  const readers = await call("GET", `${g2Path}/messages/${own.json?.id}/readers`, { token: alice.token });
  const readerNames = (readers.json?.readers ?? []).map((r) => r.username);
  check("«кто прочитал»: прочитавшие и сколько всего", readers.status === 200 && readerNames.includes(bob.username) && !readerNames.includes(dana.username) && readers.json?.total === 2, JSON.stringify(readers.json));
  const foreignReaders = await call("GET", `${g2Path}/messages/${own.json?.id}/readers`, { token: bob.token });
  check("«кто прочитал» видит только автор", foreignReaders.status === 403, `статус ${foreignReaders.status}`);

  const global = await call("GET", `/api/search?q=${encodeURIComponent(uniqueWord)}`, { token: alice.token });
  const hit = global.json?.results?.[0];
  check("поиск по всем чатам находит сообщение", global.status === 200 && hit?.id === own.json?.id && hit.chatId === g2Id && hit.chatName === "Смоук-2" && hit.fromEnd === 0, JSON.stringify(global.json));
  const eve = await newUser("e");
  extraUsers.push(eve);
  const strangerSearch = (await call("GET", `/api/search?q=${encodeURIComponent(uniqueWord)}`, { token: eve.token })).json?.results;
  check("чужие чаты в поиске не видны", Array.isArray(strangerSearch) && strangerSearch.length === 0);
  for (const user of [alice, bob, dana]) await call("POST", g2Path, { token: user.token, body: { action: "leave" } });

  console.log("\nКаналы");
  {
    const fay = await newUser("f");
    extraUsers.push(fay);
    const chName = `smoke_ch_${randomBytes(3).toString("hex")}`;
    const chBadTitle = await call("POST", "/api/chats", { token: alice.token, body: { kind: "channel", title: "  " } });
    check("канал без названия не создаётся", chBadTitle.status === 400, `статус ${chBadTitle.status}`);
    const chBadName = await call("POST", "/api/chats", { token: alice.token, body: { kind: "channel", title: "Х", username: "ab" } });
    const chReserved = await call("POST", "/api/chats", { token: alice.token, body: { kind: "channel", title: "Х", username: "kilin" } });
    check("короткое и служебное имя канала не принимаются", chBadName.status === 400 && chReserved.status === 400);
    const chBadShape = await call("POST", "/api/chats", { token: alice.token, body: { kind: "channel", title: 42 } });
    check("канал: поля не той формы — 400, не 500", chBadShape.status === 400, `статус ${chBadShape.status}`);
    const chCreated = await call("POST", "/api/chats", {
      token: alice.token,
      body: { kind: "channel", title: "Смоук-канал", description: "Новости смоука", username: chName },
    });
    const chId = chCreated.json?.chatId;
    const chPath = `/api/chats/${segment(chId ?? "")}`;
    check("публичный канал создаётся", chCreated.status === 200 && typeof chId === "string" && chId.startsWith("chn:"), JSON.stringify(chCreated.json));
    const chTaken = await call("POST", "/api/chats", { token: bob.token, body: { kind: "channel", title: "Другой", username: chName.toUpperCase() } });
    const chFree = await call("GET", `/api/channel-username?username=${chName}`, { token: bob.token });
    check("занятое имя канала не принимается (без учёта регистра)", chTaken.status === 400 && chFree.json?.available === false);
    const chAsLogin = await call("GET", `/api/auth/username/available?u=${chName}`, { token: bob.token });
    check("имя канала нельзя занять как логин человека", chAsLogin.status === 200 && chAsLogin.json?.available === false, JSON.stringify(chAsLogin.json));
    const chFresh = await call("GET", `/api/channel-username?username=free_${chName}`, { token: bob.token });
    check("свободное имя канала проверяется", chFresh.json?.available === true, JSON.stringify(chFresh.json));

    const listNew = (await call("GET", "/api/chats?channels=1", { token: alice.token })).json?.chats ?? [];
    const listOld = (await call("GET", "/api/chats", { token: alice.token })).json?.chats ?? [];
    const mineCh = listNew.find((c) => c.id === chId);
    check(
      "в списке канал виден новой сборке (владелец, можно писать), старой — нет",
      mineCh?.kind === "channel" && mineCh.channel?.role === "owner" && mineCh.channel?.canPost === true && mineCh.channel?.rights?.manage === true && !listOld.some((c) => c.id === chId),
      JSON.stringify(mineCh),
    );

    const post1 = await call("POST", `${chPath}/messages`, { token: alice.token, body: { text: "Первый пост" } });
    check("владелец публикует пост", post1.status === 200, `статус ${post1.status}`);
    const chFound = await call("GET", `/api/search/channels?q=${chName.slice(0, 9)}`, { token: bob.token });
    check("публичный канал находится поиском", chFound.json?.channels?.some((c) => c.username === chName && c.isMember === false), JSON.stringify(chFound.json));
    const foundRu = await call("GET", `/api/search/channels?q=${encodeURIComponent("смоук-канал")}`, { token: bob.token });
    check("поиск каналов по названию (кириллица, без учёта регистра)", foundRu.json?.channels?.some((c) => c.username === chName), JSON.stringify(foundRu.json));
    const card = await call("GET", `/api/channels/${chName}`, { token: bob.token });
    check("карточка канала без подписки", card.status === 200 && card.json?.channel?.subscribers === 1 && card.json?.channel?.isMember === false, JSON.stringify(card.json));
    const peek = await call("GET", `/api/channels/${chName}/messages`, { token: bob.token });
    check("посты публичного канала читаются без подписки", peek.status === 200 && peek.json?.messages?.[0]?.text === "Первый пост");
    const peekChat = await call("GET", `${chPath}/messages`, { token: bob.token });
    check("обычная лента канала без подписки закрыта", peekChat.status === 404, `статус ${peekChat.status}`);
    const peekMedia = await call("POST", `${chPath}/messages`, {
      token: alice.token,
      body: { text: "Фото поста", attachment: { kind: "image", dataUrl: PNG_1x1, name: "p.png" } },
    });
    const mediaId = (await call("GET", `/api/channels/${chName}/messages`, { token: bob.token })).json?.messages?.find((m) => m.attachment)?.id;
    const mediaPeek = mediaId ? await call("GET", `${chPath}/messages/${mediaId}/media`, { token: bob.token }) : { status: 0 };
    check("вложение поста публичного канала отдаётся без подписки", peekMedia.status === 200 && mediaPeek.status === 200, `статус ${mediaPeek.status}`);

    const preSub = await call("POST", `${chPath}/messages`, { token: bob.token, body: { text: "я не участник" } });
    check("посторонний в канал не пишет", preSub.status === 400, `статус ${preSub.status}`);
    const join = await call("POST", `/api/channels/${chName}`, { token: bob.token });
    check("подписка на публичный канал", join.status === 200 && join.json?.chatId === chId, JSON.stringify(join.json));
    const bobList = (await call("GET", "/api/chats?channels=1", { token: bob.token })).json?.chats ?? [];
    const bobCh = bobList.find((c) => c.id === chId);
    check("подписчик видит канал без права писать, старые посты — прочитанные", bobCh?.channel?.role === "subscriber" && bobCh.channel.canPost === false && bobCh.unread === 0, JSON.stringify(bobCh));
    const subPost = await call("POST", `${chPath}/messages`, { token: bob.token, body: { text: "подписчик пишет" } });
    check("подписчик в канал не пишет", subPost.status === 400 && /админ/i.test(subPost.json?.error ?? ""), JSON.stringify(subPost.json));
    const subTyping = await call("POST", `${chPath}/typing`, { token: bob.token });
    check("«печатает» в канале — без ошибок и без следа", subTyping.status === 200);

    const feed1 = (await call("GET", `${chPath}/messages?limit=50`, { token: bob.token })).json?.messages ?? [];
    const firstPost = feed1.find((m) => m.text === "Первый пост");
    check(
      "пост канала — от имени канала, с просмотрами, без «прочитано»",
      firstPost?.sender === "Смоук-канал" && firstPost.views === 0 && firstPost.read === true && firstPost.signature === null,
      JSON.stringify(firstPost),
    );
    const view1 = await call("POST", `${chPath}/views`, { token: bob.token, body: { ids: [firstPost?.id] } });
    await call("POST", `${chPath}/views`, { token: bob.token, body: { ids: [firstPost?.id] } });
    const viewOwn = await call("POST", `${chPath}/views`, { token: alice.token, body: { ids: [firstPost?.id] } });
    const feed2 = (await call("GET", `${chPath}/messages?limit=50`, { token: alice.token })).json?.messages ?? [];
    check(
      "просмотр считается один раз на человека, свой — не считается",
      view1.status === 200 && viewOwn.status === 200 && feed2.find((m) => m.id === firstPost?.id)?.views === 1,
      JSON.stringify(feed2.find((m) => m.id === firstPost?.id)),
    );
    const viewsBad = await call("POST", `${chPath}/views`, { token: bob.token, body: { ids: "все" } });
    check("просмотры: не список — 400", viewsBad.status === 400, `статус ${viewsBad.status}`);
    const react = await call("POST", `${chPath}/messages/${firstPost?.id}/reactions`, { token: bob.token, body: { emoji: "🔥" } });
    check("подписчик ставит реакцию на пост", react.status === 200, `статус ${react.status}`);
    const readersCh = await call("GET", `${chPath}/messages/${firstPost?.id}/readers`, { token: alice.token });
    check("в канале нет «кто прочитал»", readersCh.status === 403, `статус ${readersCh.status}`);

    const editOther = await call("POST", `${chPath}/messages/${firstPost?.id}/edit`, { token: bob.token, body: { text: "взлом" } });
    const pinOther = await call("POST", `${chPath}/messages/${firstPost?.id}/pin`, { token: bob.token, body: { pinned: true } });
    check("подписчик не правит и не закрепляет посты", editOther.status === 400 && pinOther.status === 400);
    const subMembers = await call("GET", `${chPath}/members`, { token: bob.token });
    const ownerMembers = await call("GET", `${chPath}/members`, { token: alice.token });
    check(
      "список подписчиков — только админам, постранично",
      subMembers.status === 403 && ownerMembers.status === 200 && ownerMembers.json?.total === 1 && ownerMembers.json?.members?.[0]?.username === bob.username,
      JSON.stringify(ownerMembers.json),
    );
    const info = (await call("GET", chPath, { token: bob.token })).json?.chat;
    check(
      "«О канале»: число подписчиков, админы (владелец), без списка подписчиков",
      info?.kind === "channel" && info.membersCount === 2 && info.members?.length === 1 && info.members[0].role === "owner" && info.channel?.description === "Новости смоука" && info.channel?.rights?.post === false,
      JSON.stringify(info),
    );

    const notOwnerAdmin = await call("POST", chPath, { token: bob.token, body: { action: "setAdmin", memberId: fay.username, admin: true } });
    check("подписчик админов не назначает", notOwnerAdmin.status === 400);
    const bobId = ownerMembers.json?.members?.[0]?.id;
    const makeAdmin = await call("POST", chPath, { token: alice.token, body: { action: "setAdmin", memberId: bobId, admin: true, rights: { post: true } } });
    const adminPost = await call("POST", `${chPath}/messages`, { token: bob.token, body: { text: "Пост админа" } });
    check("админ с правом публикации пишет", makeAdmin.status === 200 && adminPost.status === 200, `статус ${adminPost.status}`);
    const adminEditOther = await call("POST", `${chPath}/messages/${firstPost?.id}/edit`, { token: bob.token, body: { text: "чужое" } });
    const adminDeleteOther = await call("POST", `${chPath}/messages/${firstPost?.id}/delete`, { token: bob.token });
    check("админ без прав «править/удалять» чужие посты не трогает", adminEditOther.status === 400 && adminDeleteOther.status === 400);
    const adminPostId = (await call("GET", `${chPath}/messages?limit=50`, { token: alice.token })).json?.messages?.find((m) => m.text === "Пост админа")?.id;
    const ownerEdit = await call("POST", `${chPath}/messages/${adminPostId}/edit`, { token: alice.token, body: { text: "Пост админа (правка владельца)" } });
    check("владелец правит пост админа", ownerEdit.status === 200, `статус ${ownerEdit.status}`);
    const noRights = await call("POST", chPath, { token: alice.token, body: { action: "setAdmin", memberId: bobId, admin: true, rights: {} } });
    check("админ без единого права не назначается", noRights.status === 400);
    const badManage = await call("POST", chPath, { token: bob.token, body: { action: "update", title: "Захват" } });
    check("админ без права «управлять» канал не меняет", badManage.status === 400);

    const signOn = await call("POST", chPath, { token: alice.token, body: { action: "update", signatures: true, protectedContent: true } });
    const signed = (await call("GET", `${chPath}/messages?limit=50`, { token: alice.token })).json?.messages?.find((m) => m.id === adminPostId);
    check("подписи авторов включаются", signOn.status === 200 && signed?.signature === bob.username, JSON.stringify(signed));
    const fwdSaved = await call("GET", "/api/chats", { token: bob.token });
    const bobSaved = (fwdSaved.json?.chats ?? []).find((c) => c.kind === "saved");
    const fwdProtected = bobSaved ? await call("POST", `${chPath}/messages/${adminPostId}/forward`, { token: bob.token, body: { chatId: bobSaved.id } }) : { status: 0 };
    check("запрет пересылки постов действует", fwdProtected.status === 400, `статус ${fwdProtected.status}`);
    await call("POST", chPath, { token: alice.token, body: { action: "update", protectedContent: false } });
    const fwdOk = bobSaved ? await call("POST", `${chPath}/messages/${adminPostId}/forward`, { token: bob.token, body: { chatId: bobSaved.id } }) : { status: 0 };
    const savedFeed = bobSaved ? (await call("GET", `/api/chats/${segment(bobSaved.id)}/messages`, { token: bob.token })).json?.messages ?? [] : [];
    check("пересланный пост подписан именем канала", fwdOk.status === 200 && savedFeed.some((m) => m.forwardedFrom === "Смоук-канал"), JSON.stringify(savedFeed.map((m) => m.forwardedFrom)));
    const fwdInto = await call("POST", `/api/chats/${segment(bobSaved?.id ?? "")}/messages/${savedFeed[0]?.id}/forward`, { token: bob.token, body: { chatId: chId } });
    check("переслать в канал может админ с правом публикации", fwdInto.status === 200, `статус ${fwdInto.status}`);

    const sched = await call("POST", `${chPath}/messages`, { token: alice.token, body: { text: "Позже", sendAt: Date.now() + 3_600_000 } });
    check("пост можно отложить", sched.status === 200 && typeof sched.json?.scheduledId === "string", JSON.stringify(sched.json));

    // Чёрный список: удалённого не пускает ни по имени, ни по ссылке.
    await call("POST", `/api/channels/${chName}`, { token: fay.token });
    const kick = await call("POST", chPath, { token: alice.token, body: { action: "removeMember", memberId: (await call("GET", `${chPath}/members`, { token: alice.token })).json?.members?.find((m) => m.username === fay.username)?.id } });
    const rejoin = await call("POST", `/api/channels/${chName}`, { token: fay.token });
    const banned = await call("GET", `${chPath}/members?filter=banned`, { token: alice.token });
    check("удалённый подписчик не возвращается", kick.status === 200 && rejoin.status === 400 && banned.json?.total === 1, JSON.stringify(rejoin.json));
    const fayId = banned.json?.members?.[0]?.id;
    await call("POST", chPath, { token: alice.token, body: { action: "unbanMember", memberId: fayId } });
    const rejoin2 = await call("POST", `/api/channels/${chName}`, { token: fay.token });
    check("после разбана можно подписаться снова", rejoin2.status === 200, `статус ${rejoin2.status}`);

    // Частный канал: только по ссылке.
    const priv = await call("POST", "/api/chats", { token: alice.token, body: { kind: "channel", title: "Закрытый" } });
    const privPath = `/api/chats/${segment(priv.json?.chatId ?? "")}`;
    const privFound = await call("GET", "/api/search/channels?q=Закрытый", { token: bob.token });
    const privLink = await call("POST", privPath, { token: alice.token, body: { action: "inviteLink" } });
    const privBobLink = await call("POST", privPath, { token: fay.token, body: { action: "inviteLink" } });
    const privPreview = await call("GET", `/api/invite/${privLink.json?.code}`, { token: fay.token });
    const privJoin = await call("POST", `/api/invite/${privLink.json?.code}`, { token: fay.token });
    check(
      "частный канал: не в поиске, вступление по ссылке",
      priv.status === 200 && privFound.json?.channels?.length === 0 && privLink.status === 200 && privBobLink.status === 400 &&
        privPreview.json?.invite?.kind === "channel" && privJoin.status === 200,
      JSON.stringify(privPreview.json),
    );
    const privNoPeek = await call("GET", `/api/channels/${chName}x`, { token: fay.token });
    check("несуществующий канал — 404", privNoPeek.status === 404, `статус ${privNoPeek.status}`);

    // Жалоба на канал без подписки.
    const gus = await newUser("g");
    extraUsers.push(gus);
    const reportCh = await call("POST", "/api/report", { token: gus.token, body: { chatId: chId, reason: "спам" } });
    check("пожаловаться на публичный канал можно без подписки", reportCh.status === 200, `статус ${reportCh.status}`);
    const reportPriv = await call("POST", "/api/report", { token: gus.token, body: { chatId: priv.json?.chatId, reason: "спам" } });
    check("на закрытый канал посторонний пожаловаться не может", reportPriv.status === 400, `статус ${reportPriv.status}`);

    // Выход, передача, удаление.
    const ownerLeave = await call("POST", chPath, { token: alice.token, body: { action: "leave" } });
    check("владелец не может выйти из канала", ownerLeave.status === 400, JSON.stringify(ownerLeave.json));
    const subLeave = await call("POST", chPath, { token: fay.token, body: { action: "leave" } });
    check("подписчик выходит из канала", subLeave.status === 200);
    const notOwnerDelete = await call("POST", chPath, { token: bob.token, body: { action: "deleteChannel" } });
    check("удалить канал может только владелец", notOwnerDelete.status === 400);
    const transfer = await call("POST", chPath, { token: alice.token, body: { action: "transferOwner", memberId: bobId } });
    const afterTransfer = (await call("GET", chPath, { token: bob.token })).json?.chat;
    check("канал передаётся другому: он становится владельцем", transfer.status === 200 && afterTransfer?.channel?.role === "owner", JSON.stringify(afterTransfer?.channel));
    const del = await call("POST", chPath, { token: bob.token, body: { action: "deleteChannel" } });
    const gone = await call("GET", chPath, { token: bob.token });
    const goneName = await call("GET", `/api/channels/${chName}`, { token: bob.token });
    check("владелец удаляет канал: он пропадает вместе с именем", del.status === 200 && gone.status === 404 && goneName.status === 404, `статус ${del.status}/${gone.status}/${goneName.status}`);

    // Удаление аккаунта: подписчик уходит тихо, у владельца канал переходит админу.
    const hal = await newUser("h");
    const ivy = await newUser("i");
    const jon = await newUser("j");
    extraUsers.push(ivy); // hal и jon удаляются в самом тесте
    const halCh = await call("POST", "/api/chats", { token: hal.token, body: { kind: "channel", title: "Канал Хала" } });
    const halPath = `/api/chats/${segment(halCh.json?.chatId ?? "")}`;
    const halLink = await call("POST", halPath, { token: hal.token, body: { action: "inviteLink" } });
    await call("POST", `/api/invite/${halLink.json?.code}`, { token: ivy.token });
    await call("POST", `/api/invite/${halLink.json?.code}`, { token: jon.token });
    const ivyId = (await call("GET", `${halPath}/members`, { token: hal.token })).json?.members?.find((m) => m.username === ivy.username)?.id;
    await call("POST", halPath, { token: hal.token, body: { action: "setAdmin", memberId: ivyId, admin: true } });
    await call("DELETE", "/api/profile", { token: jon.token, body: { password: jon.password } });
    const afterJon = (await call("GET", halPath, { token: hal.token })).json?.chat;
    check("подписчик удалил аккаунт — канал жив, подписчиков меньше", afterJon?.kind === "channel" && afterJon.membersCount === 2, JSON.stringify(afterJon?.membersCount));
    await call("DELETE", "/api/profile", { token: hal.token, body: { password: hal.password } });
    const afterHal = (await call("GET", halPath, { token: ivy.token })).json?.chat;
    check("владелец удалил аккаунт — канал перешёл админу", afterHal?.kind === "channel" && afterHal.channel?.role === "owner", JSON.stringify(afterHal?.channel));
  }

  console.log("\nPush-токены");
  const token = randomBytes(32).toString("hex");
  const register = await call("POST", "/api/push/apns", {
    token: alice.token,
    body: { token, kind: "alert", environment: "sandbox", bundleId: "app.kilin.messenger" },
  });
  check("токен устройства регистрируется", register.status === 200, `статус ${register.status}`);
  const foreign = await call("DELETE", "/api/push/apns", { token: bob.token, body: { token } });
  check("удаление чужого токена не падает (и ничего не трогает)", foreign.status === 200, `статус ${foreign.status}`);

  console.log("\nТарифы");
  const noPlanAuth = await call("GET", "/api/plan");
  check("тарифы без входа — 401", noPlanAuth.status === 401, `статус ${noPlanAuth.status}`);
  const plan = await call("GET", "/api/plan", { token: alice.token });
  const plus = plan.json?.plans?.find((p) => p.id === "plus");
  check(
    "тарифы: у всех free, покупка закрыта",
    plan.status === 200 && plan.json?.current?.id === "free" && plan.json?.purchase?.available === false && plan.json?.visible === true,
    JSON.stringify(plan.json?.current),
  );
  check(
    "тарифы: в каталоге Plus с ценой и возможностями",
    plus?.price?.amount === 349 && plus.price.currency === "RUB" && plus.features.length >= 3 && plan.json?.compare?.length >= 3,
    JSON.stringify(plus?.price),
  );
  check(
    "тарифы: счётчик ответов Kilin — нули у нового человека",
    plan.json?.usage?.answersToday === 0 && plan.json?.usage?.answersMonth === 0 && plan.json?.notify === false,
    JSON.stringify(plan.json?.usage),
  );
  const notifyOn = await call("POST", "/api/plan", { token: alice.token, body: { notify: true } });
  const afterNotify = await call("GET", "/api/plan", { token: alice.token });
  check("«сообщить об открытии» включается", notifyOn.status === 200 && notifyOn.json?.notify === true && afterNotify.json?.notify === true);
  const notifyBad = await call("POST", "/api/plan", { token: alice.token, body: { notify: "да" } });
  check("«сообщить об открытии»: не булево — 400", notifyBad.status === 400, `статус ${notifyBad.status}`);
  const notifyBadBody = await call("POST", "/api/plan", { token: alice.token, body: "null" });
  check("«сообщить об открытии»: тело null — 400, не 500", notifyBadBody.status === 400, `статус ${notifyBadBody.status}`);
  await call("POST", "/api/plan", { token: alice.token, body: { notify: false } });
  check("«сообщить об открытии» выключается", (await call("GET", "/api/plan", { token: alice.token })).json?.notify === false);

  console.log("\nKilin");
  const model = await call("POST", "/api/assistant/models", { token: alice.token, body: { model: `нет-такой-${randomBytes(3).toString("hex")}` } });
  check("выдуманную модель выбрать нельзя", model.status === 400 || model.status === 502 || model.status === 503, `статус ${model.status}`);

  if (BOT_SECRET) {
    console.log("\nБот");
    const carol = await newUser("c"); // ни разу не открывала список чатов
    const reply = await call("POST", "/api/bot/reply", { body: { secret: BOT_SECRET, username: carol.username, text: "Сообщение от Kilin" } });
    check("бот пишет тому, у кого ещё нет чата с Kilin", reply.status === 200, `статус ${reply.status} ${JSON.stringify(reply.json)}`);
    const badSecret = await call("POST", "/api/bot/reply", { body: { secret: "не-тот", username: carol.username, text: "x" } });
    check("с чужим секретом — 403", badSecret.status === 403, `статус ${badSecret.status}`);
    await call("DELETE", "/api/profile", { token: carol.token, body: { password: carol.password } });
  } else {
    console.log("\nБот — пропущено (нет BOT_SECRET)");
  }

  console.log("\nДлина сообщений");
  const longText = await call("POST", `/api/chats/${segment(dmId)}/messages`, { token: alice.token, body: { text: "д".repeat(4096) } });
  check("сообщение в 4096 символов принимается", longText.status === 200, `статус ${longText.status} ${JSON.stringify(longText.json)}`);
  const tooLong = await call("POST", `/api/chats/${segment(dmId)}/messages`, { token: alice.token, body: { text: "д".repeat(4097) } });
  check("а в 4097 — нет", tooLong.status === 400, `статус ${tooLong.status}`);
  const listWithLong = await call("GET", "/api/chats", { token: bob.token });
  const previewText = (listWithLong.json?.chats ?? []).find((c) => c.id === dmId)?.lastMessage?.text ?? "";
  check("в списке чатов длинное сообщение обрезано до превью", previewText.length > 0 && previewText.length <= 201, `длина ${previewText.length}`);

  console.log("\nБоты");
  const runBots = async () => {
    const say = (chatId, text) => call("POST", `/api/chats/${encodeURIComponent(chatId)}/messages`, { token: alice.token, body: { text } });
    const tokenFrom = (message) => /`(\d+:[A-Za-z0-9_-]+)`/.exec(message?.text ?? "")?.[1] ?? null;

    const found = await call("GET", "/api/users/search?q=botfather", { token: alice.token });
    check("BotFather находится поиском и помечен ботом", found.json?.users?.some((u) => u.username === "botfather" && u.isBot === true), JSON.stringify(found.json));
    const reservedName = await call("GET", "/api/auth/username/available?u=smokehelperbot", { token: alice.token });
    check("человеку имя на «bot» не выдаётся", reservedName.json?.available === false, JSON.stringify(reservedName.json));

    const father = await call("POST", "/api/chats", { token: alice.token, body: { username: "botfather" } });
    const fatherChat = father.json?.chatId;
    check("чат с BotFather создаётся", father.status === 200 && typeof fatherChat === "string", `статус ${father.status}`);
    const info = await call("GET", `/api/chats/${encodeURIComponent(fatherChat)}`, { token: alice.token });
    check("в информации о чате — команды BotFather", info.json?.chat?.bot?.commands?.some((c) => c.command === "newbot"), JSON.stringify(info.json?.chat?.bot));

    await say(fatherChat, "/newbot");
    const askName = await waitForMessage(alice.token, fatherChat, (m) => /Как его назвать/.test(m.text));
    check("/newbot: BotFather спрашивает имя", Boolean(askName));
    await say(fatherChat, "Смоук Бот");
    check("затем логин", Boolean(await waitForMessage(alice.token, fatherChat, (m) => /придумайте логин/i.test(m.text))));
    await say(fatherChat, "плохое имя");
    check("некорректный логин отклоняется", Boolean(await waitForMessage(alice.token, fatherChat, (m) => /оканчиваться на «bot»/.test(m.text))));
    const botName = `sm${randomBytes(3).toString("hex")}bot`;
    await say(fatherChat, botName);
    const created = await waitForMessage(alice.token, fatherChat, (m) => tokenFrom(m) !== null);
    const botToken = tokenFrom(created);
    check("BotFather выдаёт токен", Boolean(botToken), created?.text);
    check("сообщение с токеном — от бота", created?.senderIsBot === true);

    const me = await botCall(botToken, "getMe");
    check("getMe: имя, логин и is_bot", me.status === 200 && me.json?.result?.username === botName && me.json.result.is_bot === true && me.json.result.first_name === "Смоук Бот", JSON.stringify(me.json));
    const wrongToken = await botCall(botToken.replace(/.$/, (c) => (c === "A" ? "B" : "A")), "getMe");
    check("с неверным токеном — 401", wrongToken.status === 401 && wrongToken.json?.ok === false, JSON.stringify(wrongToken.json));
    const telegramStyle = await fetch(`${BASE_URL}/bot${botToken}/getMe`).then((r) => r.json().then((json) => ({ status: r.status, json })));
    check("адрес как у Telegram: /bot<токен>/getMe", telegramStyle.status === 200 && telegramStyle.json?.result?.username === botName, JSON.stringify(telegramStyle));
    const viaGet = await fetch(`${BASE_URL}/bot${botToken}/sendChatAction?action=typing`).then((r) => r.status);
    check("GET с параметрами в строке тоже работает", viaGet === 400 || viaGet === 200, `статус ${viaGet}`);
    const docs = await fetch(`${BASE_URL}/docs/bots`);
    const docsHtml = await docs.text();
    check("документация ботов отдаётся страницей", docs.status === 200 && docsHtml.includes("Быстрый старт") && !docsHtml.includes("{{BASE_URL}}"), `статус ${docs.status}`);
    const noMethod = await botCall(botToken, "noSuchMethod");
    check("неизвестный метод — 404", noMethod.status === 404, `статус ${noMethod.status}`);

    // Занятое имя не выдаётся второй раз.
    const bobFather = await call("POST", "/api/chats", { token: bob.token, body: { username: "botfather" } });
    await call("POST", `/api/chats/${encodeURIComponent(bobFather.json.chatId)}/messages`, { token: bob.token, body: { text: "/newbot" } });
    await waitForMessage(bob.token, bobFather.json.chatId, (m) => /Как его назвать/.test(m.text));
    await call("POST", `/api/chats/${encodeURIComponent(bobFather.json.chatId)}/messages`, { token: bob.token, body: { text: "Чужой" } });
    await waitForMessage(bob.token, bobFather.json.chatId, (m) => /придумайте логин/i.test(m.text));
    await call("POST", `/api/chats/${encodeURIComponent(bobFather.json.chatId)}/messages`, { token: bob.token, body: { text: botName } });
    check("занятое имя бота не выдаётся", Boolean(await waitForMessage(bob.token, bobFather.json.chatId, (m) => /уже занято/.test(m.text))));
    await call("POST", `/api/chats/${encodeURIComponent(bobFather.json.chatId)}/messages`, { token: bob.token, body: { text: "/cancel" } });

    // Личный чат с ботом: бот первым писать не может.
    const botDm = await call("POST", "/api/chats", { token: alice.token, body: { username: botName } });
    const botChat = botDm.json?.chatId;
    check("чат с ботом создаётся", botDm.status === 200 && typeof botChat === "string");
    const callBot = await call("POST", "/api/calls", { token: alice.token, body: { action: "start", chatId: botChat, sdp: { type: "offer", sdp: "v=0" } } });
    check("боту не звонят", callBot.status === 409, `статус ${callBot.status}`);
    const cold = await botCall(botToken, "sendMessage", { chat_id: botChat, text: "первым" });
    check("бот не пишет первым", cold.status === 403, `статус ${cold.status} ${JSON.stringify(cold.json)}`);

    await say(botChat, "/start hello");
    const first = await botCall(botToken, "getUpdates", { timeout: 3 });
    const update = first.json?.result?.[0];
    check("getUpdates: сообщение человека дошло боту", update?.message?.text === "/start hello" && update.message.from?.username === alice.username && update.message.chat?.type === "private", JSON.stringify(first.json));
    const offset = (update?.update_id ?? 0) + 1;
    const rest = await botCall(botToken, "getUpdates", { offset });
    check("после подтверждения offset очередь пуста", rest.json?.result?.length === 0, JSON.stringify(rest.json));

    const sentByBot = await botCall(botToken, "sendMessage", {
      chat_id: botChat,
      text: "Выберите **ответ**",
      reply_markup: { inline_keyboard: [[{ text: "Да", callback_data: "yes" }, { text: "Сайт", url: "https://example.com" }]] },
    });
    const botMessageId = sentByBot.json?.result?.message_id;
    check("sendMessage с кнопками", sentByBot.status === 200 && typeof botMessageId === "string", JSON.stringify(sentByBot.json));
    const shown = await waitForMessage(alice.token, botChat, (m) => m.id === botMessageId, { consume: false });
    check("человек видит сообщение бота с кнопками", shown?.senderIsBot === true && shown.buttons?.[0]?.[0]?.data === "yes" && shown.buttons[0][1].url === "https://example.com", JSON.stringify(shown));
    const badButtons = await botCall(botToken, "sendMessage", { chat_id: botChat, text: "x", reply_markup: { inline_keyboard: [[{ text: "Плохая", url: "javascript:alert(1)" }]] } });
    check("кнопка со ссылкой не http(s) отклоняется", badButtons.status === 400, `статус ${badButtons.status}`);

    // Нажатие: бот получает callback_query и отвечает подсказкой.
    const press = call("POST", `/api/chats/${encodeURIComponent(botChat)}/messages/${botMessageId}/callback`, { token: alice.token, body: { data: "yes" } });
    const pressed = await botCall(botToken, "getUpdates", { offset, timeout: 5 });
    const query = pressed.json?.result?.find((u) => u.callback_query)?.callback_query;
    check("нажатие кнопки приходит боту", query?.data === "yes" && query.from?.username === alice.username && query.message?.message_id === botMessageId, JSON.stringify(pressed.json));
    if (query) await botCall(botToken, "answerCallbackQuery", { callback_query_id: query.id, text: "Принято", show_alert: false });
    const pressResult = await press;
    check("ответ бота возвращается человеку подсказкой", pressResult.status === 200 && pressResult.json?.answer?.text === "Принято", JSON.stringify(pressResult.json));
    const fake = await call("POST", `/api/chats/${encodeURIComponent(botChat)}/messages/${botMessageId}/callback`, { token: alice.token, body: { data: "no-such" } });
    check("кнопки, которой нет, нажать нельзя", fake.status === 400, `статус ${fake.status}`);
    const stranger = await call("POST", `/api/chats/${encodeURIComponent(botChat)}/messages/${botMessageId}/callback`, { token: bob.token, body: { data: "yes" } });
    check("чужой чат — 404", stranger.status === 404, `статус ${stranger.status}`);

    const edited = await botCall(botToken, "editMessageText", { chat_id: botChat, message_id: botMessageId, text: "Готово", reply_markup: { inline_keyboard: [] } });
    const afterEdit = await waitForMessage(alice.token, botChat, (m) => m.id === botMessageId && m.text === "Готово", { consume: false });
    check("бот правит своё сообщение и убирает кнопки", edited.status === 200 && afterEdit && !afterEdit.buttons && afterEdit.edited === false, JSON.stringify(afterEdit));
    const aliceEdit = await call("POST", `/api/chats/${encodeURIComponent(botChat)}/messages/${botMessageId}/edit`, { token: alice.token, body: { text: "подмена" } });
    check("человек чужое сообщение бота не правит", aliceEdit.status === 400, `статус ${aliceEdit.status}`);

    await botCall(botToken, "sendChatAction", { chat_id: botChat, action: "typing" });
    const commands = await botCall(botToken, "setMyCommands", { commands: [{ command: "start", description: "Начать" }, { command: "help", description: "Помощь" }] });
    const badCommands = await botCall(botToken, "setMyCommands", { commands: [{ command: "Плохая команда", description: "x" }] });
    check("setMyCommands принимает команды, а неверные — нет", commands.status === 200 && badCommands.status === 400, `${commands.status}/${badCommands.status}`);
    const profile = await call("GET", `/api/profile/${botName}`, { token: alice.token });
    check("профиль бота: isBot и команды", profile.json?.profile?.isBot === true && profile.json.profile.bot?.commands?.length === 2, JSON.stringify(profile.json?.profile?.bot));
    const botInfo = await call("GET", `/api/chats/${encodeURIComponent(botChat)}`, { token: alice.token });
    check("информация о чате: команды бота", botInfo.json?.chat?.bot?.commands?.[0]?.command === "start", JSON.stringify(botInfo.json?.chat?.bot));
    const summary = (await call("GET", "/api/chats", { token: alice.token })).json?.chats?.find((c) => c.id === botChat);
    check("в списке чатов собеседник помечен isBot", summary?.isBot === true);

    // Вебхук: только https и только публичные адреса.
    const hookHttp = await botCall(botToken, "setWebhook", { url: "http://example.com/hook" });
    const hookLocal = await botCall(botToken, "setWebhook", { url: "https://127.0.0.1/hook" });
    check("вебхук: http и внутренние адреса отклоняются", hookHttp.status === 400 && hookLocal.status === 400, `${hookHttp.status}/${hookLocal.status}`);
    const hookInfo = await botCall(botToken, "getWebhookInfo");
    check("getWebhookInfo: вебхука нет", hookInfo.json?.result?.url === "", JSON.stringify(hookInfo.json));

    // Группа: при включённой приватности бот видит команды, упоминания и ответы, но не всё подряд.
    const group = await call("POST", "/api/chats", { token: alice.token, body: { title: "Смоук-группа", members: [bob.username, botName] } });
    const groupId = group.json?.chatId;
    check("бота можно добавить в группу", group.status === 200 && typeof groupId === "string", JSON.stringify(group.json));
    const joined = await botCall(botToken, "getUpdates", { offset: (pressed.json?.result?.at(-1)?.update_id ?? offset) + 1 });
    check("бот получает my_chat_member о добавлении", joined.json?.result?.some((u) => u.my_chat_member?.new_status === "member" && u.my_chat_member.chat?.id === groupId), JSON.stringify(joined.json));
    await say(groupId, "обычное сообщение в группе");
    await say(groupId, `/ping@${botName} проверка`);
    await say(groupId, `эй @${botName}, ты здесь?`);
    await say(groupId, "/ping@другой_bot проверка");
    const groupUpdates = await botCall(botToken, "getUpdates", { offset: (joined.json?.result?.at(-1)?.update_id ?? 0) + 1 });
    const texts = (groupUpdates.json?.result ?? []).map((u) => u.message?.text);
    check("группа: бот видит команду и упоминание", texts.some((t) => t?.startsWith("/ping@")) && texts.some((t) => t?.includes(`@${botName}, ты`)), JSON.stringify(texts));
    check("группа: обычные сообщения и чужие команды бот не видит", texts.length === 2, JSON.stringify(texts));
    const groupSend = await botCall(botToken, "sendMessage", { chat_id: groupId, text: "Я в группе" });
    check("бот пишет в группу, где состоит", groupSend.status === 200, JSON.stringify(groupSend.json));

    // Файл: фото человека доступно боту через getFile.
    await call("POST", `/api/chats/${encodeURIComponent(botChat)}/messages`, { token: alice.token, body: { text: "", attachment: { kind: "image", dataUrl: PNG_1x1, name: "p.png", width: 1, height: 1 } } });
    const withPhoto = await botCall(botToken, "getUpdates", { offset: (groupUpdates.json?.result?.at(-1)?.update_id ?? 0) + 1, timeout: 3 });
    const photoMessage = withPhoto.json?.result?.find((u) => u.message?.attachment)?.message;
    check("боту приходит фото с file_id", photoMessage?.attachment?.type === "photo" && photoMessage.attachment.file_id === photoMessage.message_id, JSON.stringify(withPhoto.json));
    const fileInfo = await botCall(botToken, "getFile", { file_id: photoMessage?.attachment?.file_id });
    const download = await fetch(`${BASE_URL}/file/bot${botToken}/${fileInfo.json?.result?.file_path}`);
    check("getFile и скачивание файла по /file/bot<токен>/<путь>", fileInfo.status === 200 && download.status === 200 && download.headers.get("content-type") === "image/png", `${fileInfo.status}/${download.status}`);
    const sentPhoto = await botCall(botToken, "sendPhoto", { chat_id: botChat, photo: PNG_1x1, caption: "Ответ картинкой" });
    check("sendPhoto от бота", sentPhoto.status === 200 && sentPhoto.json?.result?.attachment?.type === "photo", JSON.stringify(sentPhoto.json));

    // Токен: перевыпуск отключает старый.
    await say(fatherChat, "/revoke");
    await waitForMessage(alice.token, fatherChat, (m) => /Для какого бота/.test(m.text));
    await say(fatherChat, `@${botName}`);
    const revoked = await waitForMessage(alice.token, fatherChat, (m) => /прежний больше не работает/.test(m.text));
    const newToken = tokenFrom(revoked);
    check("/revoke выдаёт новый токен", Boolean(newToken) && newToken !== botToken, revoked?.text);
    const oldToken = await botCall(botToken, "getMe");
    const freshToken = await botCall(newToken, "getMe");
    check("старый токен перестал работать, новый — работает", oldToken.status === 401 && freshToken.status === 200, `${oldToken.status}/${freshToken.status}`);

    // Чужой бот настройке не поддаётся.
    await call("POST", `/api/chats/${encodeURIComponent(bobFather.json.chatId)}/messages`, { token: bob.token, body: { text: "/setname" } });
    await waitForMessage(bob.token, bobFather.json.chatId, (m) => /Для какого бота|нет ботов/.test(m.text));
    check("у Боба нет ботов — чужой ему не предложен", !(await call("GET", `/api/chats/${encodeURIComponent(bobFather.json.chatId)}/messages`, { token: bob.token })).json?.messages?.some((m) => !m.isOwn && m.text.includes(botName)));

    // Кнопки BotFather: список ботов → карточка бота правится на месте.
    await say(fatherChat, "/mybots");
    const list = await waitForMessage(alice.token, fatherChat, (m) => /Ваши боты/.test(m.text));
    const cardButton = list?.buttons?.[0]?.[0];
    check("/mybots: список ботов с кнопками", cardButton?.text === `@${botName}` && cardButton.data?.startsWith("bot:"), JSON.stringify(list?.buttons));
    const openCard = await call("POST", `/api/chats/${encodeURIComponent(fatherChat)}/messages/${list?.id}/callback`, { token: alice.token, body: { data: cardButton?.data } });
    check("нажатие кнопки BotFather отвечает сразу", openCard.status === 200, `статус ${openCard.status} ${JSON.stringify(openCard.json)}`);
    const card = await waitForMessage(alice.token, fatherChat, (m) => m.id === list?.id && /Приватность в группах/.test(m.text), { consume: false });
    check("карточка бота открывается на месте списка", Boolean(card) && card.buttons?.some((row) => row.some((b) => b.text === "Новый токен")), JSON.stringify(card?.buttons));

    // Удаление: только с подтверждением, после него токен недействителен.
    await say(fatherChat, "/deletebot");
    await waitForMessage(alice.token, fatherChat, (m) => /Для какого бота/.test(m.text) && m.text.includes("Удалить бота"));
    await say(fatherChat, `@${botName}`);
    await waitForMessage(alice.token, fatherChat, (m) => /Чтобы подтвердить/.test(m.text));
    await say(fatherChat, "да");
    check("без точной фразы бот не удаляется", (await botCall(newToken, "getMe")).status === 200);
    await say(fatherChat, `Удалить @${botName}`);
    await waitForMessage(alice.token, fatherChat, (m) => /удалён/.test(m.text));
    check("после удаления токен недействителен", (await botCall(newToken, "getMe")).status === 401);
    check("и логин снова свободен для поиска — бота больше нет", !(await call("GET", `/api/users/search?q=${botName}`, { token: alice.token })).json?.users?.some((u) => u.username === botName));
  };
  await runBots();

  console.log("\nУборка");
  for (const user of [alice, bob, ...extraUsers]) {
    const removed = await call("DELETE", "/api/profile", { token: user.token, body: { password: user.password } });
    check(`аккаунт @${user.username} удалён`, removed.status === 200, `статус ${removed.status}`);
  }

  console.log(`\nИтог: ${passed} прошло, ${failures.length} упало`);
  if (failures.length > 0) {
    for (const name of failures) console.log(`  — ${name}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`\nСмоук-тест прерван: ${error.message}`);
  process.exit(1);
});
