import {
  authenticate,
  isFreshSession,
  listSessions,
  sessionInfoFromRequest,
  sessionLabel,
  terminateOtherSessions,
} from "@/lib/auth";
import { langOf } from "@/lib/i18n";
import { noticeSessionsTerminated } from "@/lib/system-notices";
import { after } from "next/server";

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
  const ended = await terminateOtherSessions(auth.user.id, auth.session.token);
  const userId = auth.user.id;
  const by = sessionInfoFromRequest(request);
  const lang = langOf(request);
  after(() => noticeSessionsTerminated(userId, ended.map((s) => sessionLabel(s, lang)), by, lang));
  return Response.json({ ok: true, count: ended.length });
}
