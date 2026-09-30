import { getUserFromRequest, touchLastSeen } from "@/lib/auth";
import {
  clearAssistantChat,
  regenerateAssistant,
  rememberLanguage,
  rememberTimeZone,
  stopAssistant,
  subscribeAssistant,
  type AssistantEvent,
} from "@/lib/assistant";
import { assistantChatId } from "@/lib/support";

/*
  Чат с Kilin.

  GET — поток Server-Sent Events: как идёт ответ. Сразу приходит текущее
  состояние, дальше:
    state {id, phase: waiting|thinking|writing, text}  — снимок (текст целиком)
    delta {id, text}                                    — продолжение текста
    done  {id, messageId}                               — ответ сохранён в чат (или null)
    error {id, message}                                 — не получилось
    idle  {}                                            — ничего не происходит
  POST { action: "stop" | "regenerate" } — остановить / ответить заново.
  DELETE — очистить переписку с Kilin.
*/

export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

const LIFETIME_MS = 5 * 60_000;
const HEARTBEAT_MS = 15_000;

async function authorize(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) return { error: Response.json({ error: "Требуется вход" }, { status: 401 }) };
  const { id } = await ctx.params;
  // Чат с Kilin у каждого свой, и его id однозначно следует из id пользователя.
  if (id !== assistantChatId(user.id)) {
    return { error: Response.json({ error: "Чат не найден" }, { status: 404 }) };
  }
  rememberTimeZone(user.id, request.headers.get("x-kilin-timezone"));
  rememberLanguage(user.id, request.headers.get("accept-language"));
  return { user, chatId: id };
}

export async function GET(request: Request, ctx: Ctx) {
  const auth = await authorize(request, ctx);
  if ("error" in auth) return auth.error;
  await touchLastSeen(auth.user.id);

  const encoder = new TextEncoder();
  let closed = false;
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          close();
        }
      };
      const send = (event: AssistantEvent) => {
        const { type, ...data } = event;
        write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      const close = () => {
        if (closed) return;
        closed = true;
        cleanup();
        try {
          controller.close();
        } catch {
          // Уже закрыт клиентом.
        }
      };

      write("retry: 2000\n\n");
      const unsubscribe = subscribeAssistant(auth.chatId, send);
      const heartbeat = setInterval(() => write(": ping\n\n"), HEARTBEAT_MS);
      // Соединение живёт ограниченно — клиент переподключается сам.
      const lifetime = setTimeout(close, LIFETIME_MS);
      cleanup = () => {
        unsubscribe();
        clearInterval(heartbeat);
        clearTimeout(lifetime);
      };
      request.signal.addEventListener("abort", close);
    },
    cancel() {
      closed = true;
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function POST(request: Request, ctx: Ctx) {
  const auth = await authorize(request, ctx);
  if ("error" in auth) return auth.error;

  let body: { action?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  if (body.action === "stop") {
    stopAssistant(auth.chatId);
    return Response.json({ ok: true });
  }
  if (body.action === "regenerate") {
    const result = await regenerateAssistant(auth.chatId, auth.user.id);
    if (!result.ok) return Response.json({ error: result.reason }, { status: 400 });
    return Response.json({ ok: true });
  }
  return Response.json({ error: "Неизвестное действие" }, { status: 400 });
}

export async function DELETE(request: Request, ctx: Ctx) {
  const auth = await authorize(request, ctx);
  if ("error" in auth) return auth.error;
  await clearAssistantChat(auth.chatId);
  return Response.json({ ok: true });
}
