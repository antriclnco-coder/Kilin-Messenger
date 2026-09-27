import { getUserFromRequest, touchLastSeen } from "@/lib/auth";
import { onCallChange } from "@/lib/call-store";
import { changeVersion, onLocalChange, redisEnabled } from "@/lib/db";

/*
  Мгновенные обновления: поток Server-Sent Events. Сервер не рассылает
  сами данные — только сигнал «change», по которому клиент перечитывает
  список чатов и открытый чат. Так контракт остальных API не меняется,
  а опрос раз в 2–3 секунды больше не нужен.

  Отдельное событие «call» — что-то изменилось в звонке этого человека
  (входящий, ответ, ICE-кандидат, конец): приложение сразу опрашивает
  /api/calls. Старые сборки неизвестные события пропускают.

  Один процесс (свой сервер, служба kilin-api): поток просыпается сразу по событию
  записи в базу. Несколько процессов (Vercel + Redis): поток раз в
  полторы секунды сверяет версию базы в Redis. Соединение живёт недолго
  (лимит функции на Vercel), клиент переподключается сам.
*/

export const maxDuration = 60;

const LIFETIME_MS = process.env.VERCEL ? 50_000 : 5 * 60_000;
const REDIS_CHECK_MS = 1500;
const HEARTBEAT_MS = 15_000;
const SEEN_EVERY_MS = 30_000;

export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }
  await touchLastSeen(user.id);

  const encoder = new TextEncoder();
  let closed = false;
  let wake: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };
      const off = onLocalChange(() => wake?.());
      let callPending = false;
      const offCall = onCallChange(user.id, () => {
        callPending = true;
        wake?.();
      });
      request.signal.addEventListener("abort", () => {
        closed = true;
        wake?.();
      });

      // retry — через сколько браузер переподключится после обрыва.
      let last = await changeVersion().catch(() => "");
      write(`retry: 2000\nevent: ready\ndata: ${JSON.stringify({ version: last })}\n\n`);

      const started = Date.now();
      let lastWrite = Date.now();
      let lastSeen = Date.now();
      while (!closed && Date.now() - started < LIFETIME_MS) {
        // Сигнал о звонке мог прийти, пока поток был занят записью, — тогда не ждём.
        if (!callPending) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, redisEnabled ? REDIS_CHECK_MS : HEARTBEAT_MS);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
        }
        wake = null;
        if (closed) break;
        if (callPending) {
          // Звонку важна каждая доля секунды — без паузы на склейку.
          callPending = false;
          write(`event: call\ndata: {}\n\n`);
          lastWrite = Date.now();
        }
        // Пачка записей подряд (отправка + отметка прочтения) — один сигнал.
        await new Promise((resolve) => setTimeout(resolve, 60));

        const version = await changeVersion().catch(() => last);
        const now = Date.now();
        if (version !== last) {
          last = version;
          write(`event: change\ndata: ${JSON.stringify({ version })}\n\n`);
          lastWrite = now;
        } else if (now - lastWrite >= HEARTBEAT_MS) {
          // Комментарий держит соединение живым через прокси.
          write(": ping\n\n");
          lastWrite = now;
        }
        // Открытый поток = человек в сети: опроса, который отмечал это, больше нет.
        if (now - lastSeen >= SEEN_EVERY_MS) {
          lastSeen = now;
          void touchLastSeen(user.id).catch(() => undefined);
        }
      }
      off();
      offCall();
      closed = true;
      try {
        controller.close();
      } catch {
        // Уже закрыт клиентом.
      }
    },
    cancel() {
      closed = true;
      wake?.();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // nginx перед сайтом не должен копить поток в буфере.
      "X-Accel-Buffering": "no",
    },
  });
}
