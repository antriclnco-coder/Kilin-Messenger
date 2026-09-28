import { getUserFromRequest } from "@/lib/auth";
import { setTyping } from "@/lib/chat-store";

type Ctx = { params: Promise<{ id: string }> };

// Клиент зовёт это, пока пользователь вводит текст или записывает голосовое
// или кружок; метка живёт 5 секунд на сервере, остальным видна через GET
// сообщений и списка чатов. Тело необязательно (старые сборки шлют пустое):
// {kind: "text" | "voice" | "video"} или {kind: "stop"} — перестал.
export async function POST(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let kind: unknown = "text";
  try {
    const body = (await request.json()) as { kind?: unknown } | null;
    if (body && typeof body === "object" && body.kind !== undefined) kind = body.kind;
  } catch {
    // Пустое тело — обычное «печатает».
  }
  if (kind !== "text" && kind !== "voice" && kind !== "video" && kind !== "stop") {
    return Response.json({ error: "Неизвестное действие" }, { status: 400 });
  }

  const { id } = await ctx.params;
  await setTyping(id, user.id, kind === "stop" ? null : kind);
  return Response.json({ ok: true });
}
