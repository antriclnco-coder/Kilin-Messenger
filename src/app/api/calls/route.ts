import { cookies } from "next/headers";
import { getUserFromRequest } from "@/lib/auth";
import {
  answerCall,
  cancelCall,
  declineCall,
  drainIce,
  endCall,
  getChatCall,
  getUserCallChat,
  pushIce,
  startCall,
  touchCall,
  type CallRole,
} from "@/lib/call-store";

// Опрос состояния звонка: что происходит в моём чате + мои ICE-кандидаты.
export async function GET(request: Request) {
  const cookieStore = await cookies();
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });

  const url = new URL(request.url);
  // Явный chatId — для активного звонка; без него ищем входящий.
  const chatId = url.searchParams.get("chatId") ?? (await getUserCallChat(user.id));
  if (!chatId) return Response.json({ call: null, ice: [] });

  const call = await getChatCall(chatId);
  if (!call || (call.fromUserId !== user.id && call.toUserId !== user.id)) {
    return Response.json({ call: null, ice: [] });
  }

  const role: CallRole = call.fromUserId === user.id ? "from" : "to";
  // Активный/звонящий линк продлеваем, пока стороны опрашивают.
  if (call.status === "active" || call.status === "ringing") {
    void touchCall(chatId, [call.fromUserId, call.toUserId]);
  }
  // Каждый тянет кандидаты, отложенные для его роли.
  const ice = await drainIce(chatId, role);
  return Response.json({
    call: {
      id: call.id,
      chatId: call.chatId,
      status: call.status,
      role,
      endedBy: call.endedBy ?? null,
      offer: role === "to" ? (call.offer ?? null) : null,
      answer: role === "from" ? (call.answer ?? null) : null,
    },
    ice,
  });
}

type Body = {
  action?: "start" | "answer" | "decline" | "cancel" | "end" | "ice";
  chatId?: string;
  sdp?: { type: string; sdp: string };
  candidate?: unknown;
  role?: CallRole; // роль отправителя: его кандидаты едут противоположной стороне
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
  if (!body.chatId || !body.action) {
    return Response.json({ error: "Нужны action и chatId" }, { status: 400 });
  }

  switch (body.action) {
    case "start": {
      if (!body.sdp) return Response.json({ error: "Нужен offer" }, { status: 400 });
      const result = await startCall(body.chatId, user.id, body.sdp);
      if (!result.ok) return Response.json({ error: result.reason }, { status: 409 });
      return Response.json({ ok: true, call: { id: result.call.id, chatId: body.chatId } });
    }
    case "answer": {
      if (!body.sdp) return Response.json({ error: "Нужен answer" }, { status: 400 });
      const result = await answerCall(body.chatId, user.id, body.sdp);
      if (!result.ok) return Response.json({ error: result.reason }, { status: 409 });
      return Response.json({ ok: true });
    }
    case "decline": {
      await declineCall(body.chatId, user.id);
      return Response.json({ ok: true });
    }
    case "cancel": {
      await cancelCall(body.chatId, user.id);
      return Response.json({ ok: true });
    }
    case "end": {
      await endCall(body.chatId, user.id);
      return Response.json({ ok: true });
    }
    case "ice": {
      const senderRole: CallRole = body.role === "to" ? "to" : "from";
      await pushIce(body.chatId, senderRole === "from" ? "to" : "from", body.candidate);
      return Response.json({ ok: true });
    }
    default:
      return Response.json({ error: "Неизвестное действие" }, { status: 400 });
  }
}
