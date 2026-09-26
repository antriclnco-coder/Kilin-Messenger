/*
  Telegram-бот поддержки Kilin (kilinsup_bot).

  Что делает:
  - пересылает админу сообщения пользователей из чата «Поддержка»
    (их отправляет сам сервер API — боту это не нужно);
  - принимает ответы админа и кладёт их в чат поддержки нужного юзера
    через сайт: POST /api/bot/reply.

  Как админ отвечает:
  1) ответить (reply) на сообщение пользователя в телеграме — текст уйдёт ему;
  2) командой: /to username текст сообщения.

  Запуск: node bot/bot.mjs (BOT_TOKEN, BOT_ADMIN_ID, BOT_SECRET, APP_URL
  берутся из окружения — служба kilin-bot подгружает .env, см. deploy/). Зависимостей нет,
  только встроенный fetch (Node 18+).
*/

const TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = process.env.BOT_ADMIN_ID;
const SECRET = process.env.BOT_SECRET;
const APP_URL = (process.env.APP_URL ?? "http://127.0.0.1:3000").replace(/\/$/, "");

if (!TOKEN || !ADMIN_ID || !SECRET) {
  console.error("[bot] Нет BOT_TOKEN / BOT_ADMIN_ID / BOT_SECRET в окружении — запуск отменён");
  process.exit(1);
}

const API = `https://api.telegram.org/bot${TOKEN}`;

async function tg(method, payload) {
  const response = await fetch(`${API}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(40_000), // getUpdates живёт до 30с
  });
  return response.json();
}

// Сайт мог ещё подниматься — ждём его появления.
async function waitForApp() {
  for (let attempt = 1; attempt <= 60; attempt++) {
    try {
      const response = await fetch(`${APP_URL}/api/bot/reply`, { method: "HEAD" });
      // Любой ответ (даже 405) значит, что сайт жив.
      if (response.status < 500) return;
    } catch {
      // сайт ещё не поднялся
    }
    console.log(`[bot] Ждём сайт (${attempt}/60): ${APP_URL}`);
    await new Promise((r) => setTimeout(r, 2000));
  }
  console.error("[bot] Сайт так и не поднялся — работаем дальше, ответы будут падать");
}

async function deliverToUser(username, text) {
  const response = await fetch(`${APP_URL}/api/bot/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secret: SECRET, username, text }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `сайт ответил ${response.status}`);
}

function extractUsername(message) {
  if (!message) return null;
  const match = /От: @([a-z0-9_]+)/.exec(message.text ?? message.caption ?? "");
  return match ? match[1] : null;
}

async function handleAdminMessage(msg) {
  const chatId = msg.chat.id;
  const text = (msg.text ?? "").trim();

  if (text.startsWith("/start") || text.startsWith("/help")) {
    await tg("sendMessage", {
      chat_id: chatId,
      text: [
        "Это бот поддержки Kilin.",
        "",
        "Юзер пишет в чат «Поддержка» — сообщение приходит сюда.",
        "Чтобы ответить:",
        "• ответьте (reply) на сообщение юзера — текст уйдёт именно ему;",
        "• или командой: /to username текст",
        "",
        "Один ответ = одно сообщение в чате поддержки от имени «Поддержка».",
      ].join("\n"),
    });
    return;
  }

  let username = null;
  let payload = text;

  if (text.startsWith("/to ")) {
    // /to username остальной текст
    const match = /^\/to\s+@?([a-z0-9_]{3,20})\s+([\s\S]+)$/.exec(text);
    if (!match) {
      await tg("sendMessage", { chat_id: chatId, text: "Формат: /to username текст" });
      return;
    }
    username = match[1];
    payload = match[2].trim();
  } else if (msg.reply_to_message) {
    username = extractUsername(msg.reply_to_message);
    if (!username) {
      await tg("sendMessage", {
        chat_id: chatId,
        text: "Не понял, какому юзеру ответить. Отвечайте (reply) на сообщение с «От: @username».",
      });
      return;
    }
  } else {
    await tg("sendMessage", {
      chat_id: chatId,
      text: "Ответьте (reply) на сообщение юзера или пришлите /to username текст",
    });
    return;
  }

  try {
    await deliverToUser(username, payload);
    await tg("sendMessage", {
      chat_id: chatId,
      text: `✅ Доставлено @${username}:\n\n${payload}`,
    });
  } catch (error) {
    await tg("sendMessage", {
      chat_id: chatId,
      text: `⚠️ Не доставлено @${username}: ${error.message}`,
    });
  }
}

let offset = 0;

async function pollForever() {
  for (;;) {
    let result;
    try {
      result = await tg("getUpdates", {
        offset,
        timeout: 30,
        allowed_updates: ["message"],
      });
    } catch (error) {
      console.error("[bot] getUpdates упал:", error.message);
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }

    if (!result.ok) {
      // 409 Conflict и прочее — просто подождём, чтобы не молотить вхолостую.
      console.error("[bot] Telegram error:", result.description);
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }

    for (const update of result.result ?? []) {
      offset = update.update_id + 1;
      const message = update.message;
      if (!message?.text) continue;
      // Слушаем только админа: это его личный чат с ботом.
      if (String(message.chat.id) !== String(ADMIN_ID)) continue;
      try {
        await handleAdminMessage(message);
      } catch (error) {
        console.error("[bot] Ошибка обработки:", error);
      }
    }
  }
}

await waitForApp();
console.log(`[bot] Опрос Telegram запущен, ответы для админа ${ADMIN_ID} через ${APP_URL}`);
await pollForever();
