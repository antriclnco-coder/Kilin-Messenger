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
  startCall,
  type CallRole,
  type Sdp,
} from "@/lib/call-store";
import { pushToUser } from "@/lib/push";
import { loadDb } from "@/lib/db";
import { isBlockedBetween } from "@/lib/moderation";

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
  call = await heartbeat(call, role);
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
      offer: role === "to" ? (call.offer ?? null) : null,
      answer: role === "from" ? (call.answer ?? null) : null,
    },
    ice,
  });
}

type Body = {
  action?: "start" | "answer" | "reoffer" | "decline" | "cancel" | "end" | "ice";
  chatId?: string;
  sdp?: Sdp;
  rev?: number;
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
  const chatId = body.chatId;
  if (!chatId || !body.action) {
    return Response.json({ error: "Нужны action и chatId" }, { status: 400 });
  }
  const callerName = user.username ? `@${user.username}` : "Kilin";

  switch (body.action) {
    case "start": {
      if (!body.sdp) return Response.json({ error: "Нужен offer" }, { status: 400 });
      const db = await loadDb();
      const chat = db.chats.find((c) => c.id === chatId);
      const other = chat?.members.find((id) => id !== user.id);
      if (other && isBlockedBetween(db, user.id, other)) {
        return Response.json({ error: "Звонок недоступен" }, { status: 409 });
      }
      const result = await startCall(chatId, user.id, body.sdp);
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
      if (!body.sdp) return Response.json({ error: "Нужен answer" }, { status: 400 });
      const result = await answerCall(chatId, user.id, body.sdp, body.rev ?? 0);
      if (!result.ok) return Response.json({ error: result.reason }, { status: 409 });
      return Response.json({ ok: true });
    }
    case "reoffer": {
      if (!body.sdp) return Response.json({ error: "Нужен offer" }, { status: 400 });
      const result = await reofferCall(chatId, user.id, body.sdp);
      if (!result.ok) return Response.json({ error: "Звонок не найден" }, { status: 409 });
      return Response.json({ ok: true, rev: result.rev });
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
      await pushIce(chatId, call.fromUserId === user.id ? "to" : "from", body.candidate);
      return Response.json({ ok: true });
    }
    default:
      return Response.json({ error: "Неизвестное действие" }, { status: 400 });
  }
}
