import { cookies } from "next/headers";
import { touchLastSeen, getUserFromRequest } from "@/lib/auth";
import { createDm, createGroup, listChats } from "@/lib/chat-store";

export async function GET(request: Request) {
  const cookieStore = await cookies();
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }
  await touchLastSeen(user.id);

  return Response.json({ chats: await listChats(user.id) });
}

export async function POST(request: Request) {
  const cookieStore = await cookies();
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: { username?: string; title?: string; members?: string[] };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  // { username } — личный чат, { title, members } — группа.
  if (body.title !== undefined || Array.isArray(body.members)) {
    const result = await createGroup(user.id, body.title ?? "", body.members ?? []);
    if (!result.ok) {
      return Response.json({ error: result.reason }, { status: 400 });
    }
    return Response.json({ ok: true, chatId: result.chatId });
  }

  const result = await createDm(user.id, body.username ?? "");
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  return Response.json({ ok: true, chatId: result.chatId });
}
