import { getUserFromRequest } from "@/lib/auth";
import { listBlocked, setBlocked } from "@/lib/moderation";

// Список заблокированных, блокировка и разблокировка по username.
export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });
  return Response.json({ usernames: await listBlocked(user.id) });
}

async function change(request: Request, blocked: boolean) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });

  let body: { username?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  const result = await setBlocked(user.id, body.username ?? "", blocked);
  if (!result.ok) return Response.json({ error: result.reason }, { status: 400 });
  return Response.json({ ok: true });
}

export async function POST(request: Request) {
  return change(request, true);
}

export async function DELETE(request: Request) {
  return change(request, false);
}
