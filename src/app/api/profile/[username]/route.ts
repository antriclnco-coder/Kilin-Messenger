import { getUserFromRequest } from "@/lib/auth";
import { publicProfile } from "@/lib/contacts";

// Профиль любого пользователя для попапа в чате.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ username: string }> },
) {
  const { username } = await params;
  const me = await getUserFromRequest(request);
  if (!me) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  const result = await publicProfile(me.id, username);
  if (!result) {
    return Response.json({ error: "Пользователь не найден" }, { status: 404 });
  }
  return Response.json(result);
}
