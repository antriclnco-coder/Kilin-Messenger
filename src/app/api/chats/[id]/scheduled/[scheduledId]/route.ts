import { getUserFromRequest } from "@/lib/auth";
import { cancelScheduled, rescheduleMessage, sendScheduledNow } from "@/lib/chat-extras";

type Ctx = { params: Promise<{ id: string; scheduledId: string }> };

// Отложенное сообщение: { action: "sendNow" } или { action: "reschedule", sendAt }.
export async function POST(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: { action?: string; sendAt?: number };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const { id, scheduledId } = await ctx.params;
  const result =
    body.action === "sendNow"
      ? await sendScheduledNow(id, scheduledId, user.id)
      : body.action === "reschedule"
        ? await rescheduleMessage(id, scheduledId, user.id, Number(body.sendAt))
        : { ok: false as const, reason: "Неизвестное действие" };
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  return Response.json({ ok: true });
}

// Отменить отложенное.
export async function DELETE(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  const { id, scheduledId } = await ctx.params;
  const result = await cancelScheduled(id, scheduledId, user.id);
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  return Response.json({ ok: true });
}
