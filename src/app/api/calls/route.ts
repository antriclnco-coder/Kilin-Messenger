import { after } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import {
  answerCall,
  cancelCall,
  declineCall,
  drainIce,
  endCall,
  getChatCall,
  getUserCallChat,
  heartbeat,
  pushIce,
  reofferCall,
  requestRestart,
  startCall,
  type CallState,
  type CallRole,
  type Sdp,
} from "@/lib/call-store";
import { pushToUser } from "@/lib/push";
import { isBlockedBetween } from "@/lib/moderation";
import { canCall } from "@/lib/privacy";
import { companionOf, usernameOf } from "@/lib/rows";

const MAX_SDP_LENGTH = 100_000;
const MAX_CANDIDATE_LENGTH = 2_000;

// Описание соединения из тела запроса: только {type, sdp} и разумного размера.
function readSdp(value: unknown, type: "offer" | "answer"): Sdp | null {
  if (typeof value !== "object" || value === null) return null;
  const { type: kind, sdp } = value as Record<string, unknown>;
  if (kind !== type || typeof sdp !== "string" || !sdp || sdp.length > MAX_SDP_LENGTH) return null;
  return { type, sdp };
}

type Candidate = { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null };

// ICE-кандидат уходит собеседнику как есть — лишние поля отбрасываем.
function readCandidate(value: unknown): Candidate | null {
  if (typeof value !== "object" || value === null) return null;
  const { candidate, sdpMid, sdpMLineIndex } = value as Record<string, unknown>;
  if (typeof candidate !== "string" || candidate.length > MAX_CANDIDATE_LENGTH) return null;
  const result: Candidate = { candidate };
  if (typeof sdpMid === "string" && sdpMid.length <= 64) result.sdpMid = sdpMid;
  if (typeof sdpMLineIndex === "number" && Number.isInteger(sdpMLineIndex) && sdpMLineIndex >= 0 && sdpMLineIndex < 64) {
    result.sdpMLineIndex = sdpMLineIndex;
  }
  return result;
}

// Имя для push: «@логин» звонящего.
async function callerTitle(userId: string): Promise<string> {
  const username = usernameOf(userId);
  return username ? `@${username}` : "Звонок";
}

// Вызов закончился без ответа — принимающему «Пропущенный звонок» тем же
// tag, что и «Входящий звонок»: уведомление в шторке заменяется.
function notifyMissed(call: CallState): void {
  after(async () => {
    try {
      await pushToUser(call.toUserId, {
        title: await callerTitle(call.fromUserId),
        body: "Пропущенный звонок",
        chatId: call.chatId,
        tag: `call-${call.chatId}`,
      });
    } catch {
      // Push не критичен: пропущенный виден и в истории звонков.
    }
  });
}

// Опрос состояния звонка: что происходит в моём чате + ICE-кандидаты для меня.
export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });

  const url = new URL(request.url);
  // Явный chatId — для текущего звонка; без него ищем входящий.
  const chatId = url.searchParams.get("chatId") ?? (await getUserCallChat(user.id));
  if (!chatId) return Response.json({ call: null, ice: [] });

  let call = await getChatCall(chatId);
  if (!call || (call.fromUserId !== user.id && call.toUserId !== user.id)) {
    return Response.json({ call: null, ice: [] });
  }

  const role: CallRole = call.fromUserId === user.id ? "from" : "to";
  const wasRinging = call.status === "ringing";
  call = await heartbeat(call, role);
  if (wasRinging && call.status === "ended" && call.unanswered) notifyMissed(call);
  // Пока принимающий не поднял трубку, его кандидаты ждут на сервере:
  // сессии, чтобы их применить, у него ещё нет.
  const ice = call.status === "ringing" && role === "to" ? [] : await drainIce(chatId, role);
  return Response.json({
    call: {
      id: call.id,
      chatId: call.chatId,
      status: call.status,
      role,
      rev: call.rev,
      endedBy: call.endedBy ?? null,
      lost: call.lost ?? false,
      unanswered: call.unanswered ?? false,
      restartSeq: call.restartSeq ?? 0,
      offer: role === "to" ? (call.offer ?? null) : null,
      answer: role === "from" ? (call.answer ?? null) : null,
    },
    ice,
  });
}

type Body = {
  action?: "start" | "answer" | "reoffer" | "restart" | "decline" | "cancel" | "end" | "ice";
  chatId?: unknown;
  sdp?: unknown;
  rev?: unknown;
  candidate?: unknown;
};

export async function POST(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });

  let body: Body;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  const chatId = typeof body.chatId === "string" && body.chatId.length <= 200 ? body.chatId : "";
  if (!chatId || !body.action) {
    return Response.json({ error: "Нужны action и chatId" }, { status: 400 });
  }
  // Не «Kilin»: так зовут ИИ-ассистента, и казалось бы, что звонит он.
  const callerName = user.username ? `@${user.username}` : "Звонок";

  switch (body.action) {
    case "start": {
      const offer = readSdp(body.sdp, "offer");
      if (!offer) return Response.json({ error: "Нужен offer" }, { status: 400 });
      const other = companionOf(chatId, user.id);
      if (other && isBlockedBetween(user.id, other)) {
        return Response.json({ error: "Звонок недоступен" }, { status: 409 });
      }
      if (other && !canCall(user.id, other)) {
        return Response.json({ error: "Этот человек ограничил, кто может ему звонить" }, { status: 409 });
      }
      const result = await startCall(chatId, user.id, offer);
      if (!result.ok) return Response.json({ error: result.reason }, { status: 409 });
      // Приложение у собеседника может быть свёрнуто: зовём push-уведомлением.
      after(() =>
        pushToUser(result.call.toUserId, {
          title: callerName,
          body: "📞 Входящий звонок",
          chatId,
          tag: `call-${chatId}`,
          kind: "call",
          callId: result.call.id,
          sender: user.username ?? undefined,
        }).catch(() => undefined),
      );
      return Response.json({ ok: true, call: { id: result.call.id, chatId } });
    }
    case "answer": {
      const answer = readSdp(body.sdp, "answer");
      if (!answer) return Response.json({ error: "Нужен answer" }, { status: 400 });
      const rev = typeof body.rev === "number" && Number.isInteger(body.rev) ? body.rev : 0;
      const result = await answerCall(chatId, user.id, answer, rev);
      if (!result.ok) return Response.json({ error: result.reason }, { status: 409 });
      return Response.json({ ok: true });
    }
    case "reoffer": {
      const offer = readSdp(body.sdp, "offer");
      if (!offer) return Response.json({ error: "Нужен offer" }, { status: 400 });
      const result = await reofferCall(chatId, user.id, offer);
      if (!result.ok) return Response.json({ error: "Звонок не найден" }, { status: 409 });
      return Response.json({ ok: true, rev: result.rev });
    }
    case "restart": {
      const result = await requestRestart(chatId, user.id);
      if (!result.ok) return Response.json({ error: "Звонок не найден" }, { status: 409 });
      return Response.json({ ok: true });
    }
    case "decline": {
      await declineCall(chatId, user.id);
      return Response.json({ ok: true });
    }
    case "cancel": {
      const result = await cancelCall(chatId, user.id);
      if (result.ok) {
        // Тем же tag заменяем «Входящий звонок» в шторке уведомлений.
        after(() =>
          pushToUser(result.toUserId, {
            title: callerName,
            body: "Пропущенный звонок",
            chatId,
            tag: `call-${chatId}`,
          }).catch(() => undefined),
        );
      }
      return Response.json({ ok: true });
    }
    case "end": {
      await endCall(chatId, user.id);
      return Response.json({ ok: true });
    }
    case "ice": {
      // Кандидат уходит собеседнику. Роль берём из звонка, а не из запроса:
      // посторонний не подсунет кандидатов в чужой разговор.
      const call = await getChatCall(chatId);
      if (!call || call.status === "ended" || (call.fromUserId !== user.id && call.toUserId !== user.id)) {
        return Response.json({ error: "Звонок не найден" }, { status: 409 });
      }
      const candidate = readCandidate(body.candidate);
      if (!candidate) return Response.json({ error: "Некорректный кандидат" }, { status: 400 });
      await pushIce(call, call.fromUserId === user.id ? "to" : "from", candidate);
      return Response.json({ ok: true });
    }
    default:
      return Response.json({ error: "Неизвестное действие" }, { status: 400 });
  }
}
