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

  console.log("\nPush-токены");
  const token = randomBytes(32).toString("hex");
  const register = await call("POST", "/api/push/apns", {
    token: alice.token,
    body: { token, kind: "alert", environment: "sandbox", bundleId: "app.kilin.messenger" },
  });
  check("токен устройства регистрируется", register.status === 200, `статус ${register.status}`);
  const foreign = await call("DELETE", "/api/push/apns", { token: bob.token, body: { token } });
  check("удаление чужого токена не падает (и ничего не трогает)", foreign.status === 200, `статус ${foreign.status}`);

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

  console.log("\nУборка");
  for (const user of [alice, bob]) {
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
