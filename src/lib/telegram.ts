/*
  Отправка сообщений в поддержку админу через Telegram-бота.
  Токен и id админа берутся из .env (BOT_TOKEN, BOT_ADMIN_ID).
  Не настроено или упало — молча: пересылка не должна ломать отправку
  сообщений в самом Kilin.
*/

const BOT_TOKEN = process.env.BOT_TOKEN;
const BOT_ADMIN_ID = process.env.BOT_ADMIN_ID;

export async function sendToAdmin(text: string): Promise<void> {
  if (!BOT_TOKEN || !BOT_ADMIN_ID) return;
  try {
    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: BOT_ADMIN_ID,
        text,
        // Отключаем превью ссылок: в поддержке иногда присылают URL.
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    // Телеграм недоступен — сообщение всё равно доставлено в Kilin.
  }
}

export function telegramConfigured(): boolean {
  return Boolean(BOT_TOKEN && BOT_ADMIN_ID);
}
