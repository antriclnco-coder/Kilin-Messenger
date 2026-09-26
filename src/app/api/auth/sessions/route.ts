import {
  authenticate,
  isFreshSession,
  listSessions,
  terminateOtherSessions,
} from "@/lib/auth";

// Активные сеансы (устройства) пользователя.
export async function GET(request: Request) {
  const auth = await authenticate(request);
  if (!auth) return Response.json({ error: "Требуется вход" }, { status: 401 });
  const sessions = await listSessions(auth.user.id, auth.session.token);
  return Response.json({ sessions, canTerminate: !isFreshSession(auth.session) });
}

// Завершить все сеансы, кроме текущего.
export async function DELETE(request: Request) {
  const auth = await authenticate(request);
  if (!auth) return Response.json({ error: "Требуется вход" }, { status: 401 });
  if (isFreshSession(auth.session)) {
    return Response.json(
      { error: "Завершать другие сеансы можно через сутки после входа на этом устройстве" },
      { status: 403 },
    );
  }
  const count = await terminateOtherSessions(auth.user.id, auth.session.token);
  return Response.json({ ok: true, count });
}
