/*
  Старт службы kilin-api: база открывается сразу (и, если на сервере ещё
  старая .data/db.json, переносится в SQLite — ошибка видна в журнале
  при запуске, а не на первом запросе), затем фоновая доставка отложенных.
*/

const INTERVAL_MS = 15_000;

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
}
