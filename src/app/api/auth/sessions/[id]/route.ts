import {
  authenticate,
  isFreshSession,
  sessionId,
  sessionInfoFromRequest,
  sessionLabel,
  terminateSession,
} from "@/lib/auth";
import { langOf } from "@/lib/i18n";
import { noticeSessionsTerminated } from "@/lib/system-notices";
import { after } from "next/server";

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
  const ended = await terminateSession(auth.user.id, id);
  if (!ended) {
    return Response.json({ error: "Сеанс не найден" }, { status: 404 });
  }
  // Свой сеанс — это выход, о нём не сообщаем; чужой — в «Системные уведомления».
  if (!own) {
    const userId = auth.user.id;
    const by = sessionInfoFromRequest(request);
    const lang = langOf(request);
    after(() => noticeSessionsTerminated(userId, [sessionLabel(ended, lang)], by, lang));
  }
  return Response.json({ ok: true });
}
