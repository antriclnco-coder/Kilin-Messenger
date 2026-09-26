/*
  Фоновая доставка отложенных сообщений на своём сервере (служба kilin-api).
  На Vercel постоянного процесса нет — там отложенные уходят при первом
  обращении любого клиента к списку чатов или ленте (см. takeDueScheduled).
*/

const INTERVAL_MS = 15_000;

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.VERCEL) return;
  const { deliverDueScheduled } = await import("./lib/chat-extras");
  const timer = setInterval(() => {
    void deliverDueScheduled().catch(() => undefined);
  }, INTERVAL_MS);
  timer.unref?.();
}
