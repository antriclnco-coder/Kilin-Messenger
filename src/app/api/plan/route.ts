import { getUserFromRequest } from "@/lib/auth";
import { planOverview, setPlanNotify } from "@/lib/plans";
import { hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

/*
  Тарифы Kilin (Kilin Plus). Покупка пока закрыта: у всех «free».
  GET  → каталог тарифов, текущий тариф, `purchase.available` (сейчас false),
         `notify` (просил ли человек сообщить об открытии) и сколько ответов
         Kilin он получил сегодня и в этом месяце.
  POST { notify: boolean } — «сообщите, когда откроется» (включить/выключить).
*/

export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });
  return Response.json(planOverview(user.id));
}

export async function POST(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });

  const limit = await hitRateLimit(`plan-notify:${user.id}`, 30, 3600);
  if (!limit.ok) return tooManyAttempts(limit.retryAfter);

  let body: { notify?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || typeof body.notify !== "boolean") {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  setPlanNotify(user.id, body.notify);
  return Response.json({ ok: true, notify: body.notify });
}
