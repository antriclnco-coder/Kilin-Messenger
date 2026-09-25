import { setUserIdentity, getUserFromRequest } from "@/lib/auth";

// Шаг регистрации «Как вас зовут»: логин, имя, фамилия и номер.
export async function POST(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: { username?: string; firstName?: string; lastName?: string; phone?: string | null };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const result = await setUserIdentity(user.id, {
    username: body.username ?? "",
    firstName: body.firstName,
    lastName: body.lastName,
    phone: body.phone,
  });
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }

  return Response.json({ ok: true, username: result.user.username });
}
