import { createHash, timingSafeEqual } from "node:crypto";
import { getUserByUsername } from "@/lib/auth";
import { ensureAssistantChat, MAX_MESSAGE_LENGTH, sendMessage } from "@/lib/chat-store";
import { plainPreview } from "@/lib/assistant-prompt";
import { pushToUser } from "@/lib/push";
import { SUPPORT_DISPLAY_NAME, SUPPORT_USER_ID, SUPPORT_USERNAME } from "@/lib/support";

/*
  Внутренний эндпоинт для Telegram-бота (bot/bot.mjs): админ пишет
  человеку командой /to — бот кладёт сообщение в его чат с Kilin от имени
  Kilin и шлёт push. Защита общим секретом BOT_SECRET из .env.
*/

export async function POST(request: Request) {
  const secret = process.env.BOT_SECRET;
  if (!secret) {
    return Response.json({ error: "Бот не настроен" }, { status: 503 });
  }

  let body: { secret?: string; username?: string; text?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  if (typeof body.secret !== "string" || !sameSecret(body.secret, secret)) {
    return Response.json({ error: "Доступ запрещён" }, { status: 403 });
  }

  const username = (body.username ?? "").trim().toLowerCase();
  const text = (body.text ?? "").trim();
  if (!username || !text) {
    return Response.json({ error: "Нужны username и text" }, { status: 400 });
  }
  if (text.length > MAX_MESSAGE_LENGTH) {
    return Response.json({ error: `Ответ длиннее ${MAX_MESSAGE_LENGTH} символов` }, { status: 400 });
  }

  const target = await getUserByUsername(username);
  if (!target) {
    return Response.json({ error: "Пользователь не найден" }, { status: 404 });
  }

  // Чат пользователя с Kilin мог ещё не существовать, если он ни разу
  // не открывал список чатов — создаём так же, как в listChats.
  const supportChatId = await ensureAssistantChat(target.id);
  const result = await sendMessage(supportChatId, SUPPORT_USER_ID, text);
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  // Без push человек не узнал бы о сообщении, пока сам не откроет чат
  // (если только он не выключил звук этого чата).
  if (result.kind === "sent" && !result.duplicate && !result.recipients.some((r) => r.muted)) {
    void pushToUser(target.id, {
      title: SUPPORT_DISPLAY_NAME,
      body: plainPreview(text) || "Новое сообщение",
      chatId: supportChatId,
      tag: `kilin-${supportChatId}`,
      messageId: result.messageId,
      sender: SUPPORT_USERNAME,
    }).catch(() => undefined);
  }
  return Response.json({ ok: true });
}

// Сравнение за постоянное время: по скорости ответа секрет не подобрать.
// Хэши выравнивают длину — timingSafeEqual требует буферы одного размера.
function sameSecret(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}
