import { cookies } from "next/headers";
import { setUserUsername, getUserFromRequest } from "@/lib/auth";

export async function POST(request: Request) {
  const cookieStore = await cookies();
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: { username?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const result = await setUserUsername(user.id, body.username ?? "");
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }

  return Response.json({ ok: true, username: result.user.username });
}
