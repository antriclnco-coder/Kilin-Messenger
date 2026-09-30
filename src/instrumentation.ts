/*
  Старт службы kilin-api: база открывается сразу (и, если на сервере ещё
  старая .data/db.json, переносится в SQLite — ошибка видна в журнале
  при запуске, а не на первом запросе), затем фоновые задачи: доставка
  отложенных и самоудаление неактивных аккаунтов (настройка в профиле).
*/

const INTERVAL_MS = 15_000;
const INACTIVE_CHECK_MS = 60 * 60 * 1000;

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { sql } = await import("./lib/db");
  try {
    sql();
  } catch (error) {
    console.error("[db] не удалось открыть базу", error);
  }
  const { deliverDueScheduled } = await import("./lib/chat-extras");
  const timer = setInterval(() => {
    void deliverDueScheduled().catch(() => undefined);
  }, INTERVAL_MS);
  timer.unref?.();

  // Вебхуки ботов: повторы и события, накопившиеся до перезапуска.
  const { flushDueWebhooks } = await import("./lib/bot-webhook");
  const webhookTimer = setInterval(() => {
    void flushDueWebhooks().catch(() => undefined);
  }, INTERVAL_MS);
  webhookTimer.unref?.();

  const { inactiveAccounts } = await import("./lib/privacy");
  const { removeAccount } = await import("./lib/auth");
  const purge = () => {
    try {
      for (const userId of inactiveAccounts()) {
        removeAccount(userId);
        console.log(`[privacy] аккаунт ${userId} удалён: истёк срок неактивности`);
      }
    } catch (error) {
      console.error("[privacy] самоудаление неактивных не удалось", error);
    }
  };
  purge();
  const purgeTimer = setInterval(purge, INACTIVE_CHECK_MS);
  purgeTimer.unref?.();
}
