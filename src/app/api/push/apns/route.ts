import { authenticate, getUserFromRequest, sessionId } from "@/lib/auth";
import { removeApnsToken, saveApnsToken } from "@/lib/push";

// Регистрация токена устройства iOS. kind: alert — сообщения, voip — звонки.
type Body = {
  token?: string;
  kind?: string;
  environment?: string;
  bundleId?: string;
};

const TOKEN_PATTERN = /^[0-9a-f]{32,200}$/;
const BUNDLE_PATTERN = /^[A-Za-z0-9.-]{3,155}$/;

export async function POST(request: Request) {
  const auth = await authenticate(request);
  if (!auth) return Response.json({ error: "Требуется вход" }, { status: 401 });
  const { user, session } = auth;

  let body: Body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  const token = (body.token ?? "").toLowerCase();
  if (!TOKEN_PATTERN.test(token)) {
    return Response.json({ error: "Некорректный токен" }, { status: 400 });
  }
  if (body.kind !== "alert" && body.kind !== "voip") {
    return Response.json({ error: "kind: alert или voip" }, { status: 400 });
  }
  if (body.environment !== "sandbox" && body.environment !== "production") {
    return Response.json({ error: "environment: sandbox или production" }, { status: 400 });
  }
  if (!BUNDLE_PATTERN.test(body.bundleId ?? "")) {
    return Response.json({ error: "Некорректный bundleId" }, { status: 400 });
  }

  await saveApnsToken(user.id, {
    token,
    kind: body.kind,
    environment: body.environment,
    bundleId: body.bundleId as string,
    sessionId: sessionId(session.token),
  });
  return Response.json({ ok: true });
}

export async function DELETE(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });

  let body: Body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  if (!body.token) return Response.json({ error: "Нужен token" }, { status: 400 });
  await removeApnsToken(user.id, body.token.toLowerCase());
  return Response.json({ ok: true });
}
