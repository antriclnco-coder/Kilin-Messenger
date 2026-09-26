import { authenticate, isFreshSession, sessionId, terminateSession } from "@/lib/auth";

// Завершить один сеанс. Свой текущий — это выход, его можно всегда;
// чужой — только с устройства, где вошли больше суток назад.
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const auth = await authenticate(request);
  if (!auth) return Response.json({ error: "Требуется вход" }, { status: 401 });

  const own = sessionId(auth.session.token) === id;
  if (!own && isFreshSession(auth.session)) {
    return Response.json(
      { error: "Завершать другие сеансы можно через сутки после входа на этом устройстве" },
      { status: 403 },
    );
  }
  if (!(await terminateSession(auth.user.id, id))) {
    return Response.json({ error: "Сеанс не найден" }, { status: 404 });
  }
  return Response.json({ ok: true });
}
