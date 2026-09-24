import { cookies } from "next/headers";
import { getUserFromRequest } from "@/lib/auth";
import { saveSubscription, removeSubscription } from "@/lib/push";

type Body = {
  endpoint?: string;
  keys?: { p256dh?: string; auth?: string };
};

export async function POST(request: Request) {
  const cookieStore = await cookies();
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });

  let body: Body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  if (!body.endpoint || !body.keys?.p256dh || !body.keys?.auth) {
    return Response.json({ error: "Неполная подписка" }, { status: 400 });
  }

  await saveSubscription(user.id, {
    endpoint: body.endpoint,
    keys: { p256dh: body.keys.p256dh, auth: body.keys.auth },
  });
  return Response.json({ ok: true });
}

export async function DELETE(request: Request) {
  const cookieStore = await cookies();
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });

  let body: Body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  if (!body.endpoint) {
    return Response.json({ error: "Нужен endpoint" }, { status: 400 });
  }
  await removeSubscription(body.endpoint);
  return Response.json({ ok: true });
}
