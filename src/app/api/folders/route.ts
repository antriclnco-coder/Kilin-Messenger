import { getUserFromRequest } from "@/lib/auth";
import { getFolders, setFolders } from "@/lib/chat-extras";

// Папки чатов пользователя. Они же приходят в GET /api/chats.
export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }
  return Response.json({ folders: await getFolders(user.id) });
}

// Весь список папок целиком: { folders: [{ id?, name, emoji?, chatIds }] }.
export async function PUT(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: { folders?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const result = await setFolders(user.id, body.folders);
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  return Response.json({ ok: true, folders: result.folders });
}
