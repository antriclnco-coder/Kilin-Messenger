import { getUserFromRequest } from "@/lib/auth";
import { pressButton } from "@/lib/bot-api";

type Ctx = { params: Promise<{ id: string; messageId: string }> };

// Нажатие кнопки под сообщением бота: {data} из кнопки. Ответ — подсказка бота
// (answerCallbackQuery), если он успел ответить за несколько секунд.
export async function POST(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }
  let body: { data?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  if (typeof body.data !== "string" || !body.data) {
    return Response.json({ error: "Нужно поле data" }, { status: 400 });
  }

  const { id, messageId } = await ctx.params;
  const result = await pressButton(user.id, id, messageId, body.data);
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: result.status });
  }
  const answer = result.answer;
  return Response.json({
    ok: true,
    answer: answer ? { text: answer.text ?? null, alert: answer.showAlert === true, url: answer.url ?? null } : null,
  });
}
