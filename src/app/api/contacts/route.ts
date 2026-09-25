import { getUserFromRequest } from "@/lib/auth";
import { addContact, listContacts, removeContact } from "@/lib/contacts";
import { hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

// Мои контакты: список, добавление по логину или номеру, удаление.
export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });
  return Response.json({ contacts: await listContacts(user.id) });
}

export async function POST(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });

  let body: { username?: string; phone?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  // Поиск по номеру отвечает, есть ли человек в Kilin, — перебирать
  // им номера подряд не даём.
  if (body.phone !== undefined) {
    const limited = await hitRateLimit(`contact-phone:${user.id}`, 30, 60 * 60);
    if (!limited.ok) return tooManyAttempts(limited.retryAfter);
  }

  const result = await addContact(user.id, {
    username: typeof body.username === "string" ? body.username : undefined,
    phone: typeof body.phone === "string" ? body.phone : undefined,
  });
  if (!result.ok) return Response.json({ error: result.reason }, { status: result.status });
  return Response.json({ ok: true, contact: result.contact });
}

export async function DELETE(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });

  let body: { username?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  const result = await removeContact(user.id, body.username ?? "");
  if (!result.ok) return Response.json({ error: result.reason }, { status: 404 });
  return Response.json({ ok: true });
}
