import { stmt } from "./db";
import { quietly } from "./bot-updates";
import { botByUserId, recordWebhookError } from "./bots";
import { postPublic } from "./web-tools";

/*
  Вебхук бота: события уходят на его адрес POST-ом, по одному и по порядку
  (как у Telegram). 2xx — событие доставлено и удалено; иначе повтор с
  нарастающей паузой (до минуты), последняя ошибка видна в getWebhookInfo.
  Событие, которое не удалось доставить 20 раз, отбрасывается, чтобы не
  держать очередь. Заголовок X-Kilin-Bot-Api-Secret-Token несёт secret_token
  из setWebhook — по нему бот отличает Kilin от посторонних.
*/

const MAX_ATTEMPTS = 20;
const MAX_PER_FLUSH = 100;

const running = new Set<string>();
const retryAt = new Map<string, number>();

export async function flushWebhook(botId: string): Promise<void> {
  if (running.has(botId)) return;
  running.add(botId);
  try {
    for (let sent = 0; sent < MAX_PER_FLUSH; sent++) {
      const bot = botByUserId(botId);
      if (!bot?.webhookUrl) return;
      if ((retryAt.get(botId) ?? 0) > Date.now()) return;
      const next = stmt("SELECT id, payload, attempts FROM bot_updates WHERE bot_id = ? ORDER BY id LIMIT 1").get(botId) as
        | { id: number; payload: string; attempts: number }
        | undefined;
      if (!next) return;
      try {
        const body = JSON.stringify({ update_id: next.id, ...JSON.parse(next.payload) });
        const { status } = await postPublic(
          bot.webhookUrl,
          body,
          "application/json",
          bot.webhookSecret ? { "X-Kilin-Bot-Api-Secret-Token": bot.webhookSecret } : {},
        );
        if (status < 200 || status >= 300) throw new Error(`Сервер бота ответил кодом ${status}`);
        quietly(() => stmt("DELETE FROM bot_updates WHERE id = ?").run(next.id));
        retryAt.delete(botId);
        if (bot.webhookError) recordWebhookError(botId, null);
      } catch (error) {
        const attempts = next.attempts + 1;
        recordWebhookError(botId, error instanceof Error ? error.message : "Ошибка доставки");
        quietly(() => {
          if (attempts >= MAX_ATTEMPTS) stmt("DELETE FROM bot_updates WHERE id = ?").run(next.id);
          else stmt("UPDATE bot_updates SET attempts = ? WHERE id = ?").run(attempts, next.id);
        });
        retryAt.set(botId, Date.now() + Math.min(60_000, 1000 * 2 ** Math.min(attempts, 6)));
        return;
      }
    }
  } finally {
    running.delete(botId);
  }
}

// Фоновый проход (instrumentation.ts): повторы и события, накопившиеся до перезапуска.
export async function flushDueWebhooks(): Promise<void> {
  const ids = stmt(
    "SELECT DISTINCT b.user_id FROM bots b JOIN bot_updates u ON u.bot_id = b.user_id WHERE b.webhook_url IS NOT NULL",
  ).all() as { user_id: string }[];
  await Promise.all(ids.map((row) => flushWebhook(row.user_id).catch(() => undefined)));
}

// Вебхук сняли или сменили — пауза больше не нужна.
export function resetWebhookBackoff(botId: string): void {
  retryAt.delete(botId);
}
