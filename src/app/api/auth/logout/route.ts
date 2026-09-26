import { destroySession } from "@/lib/auth";

// Выход: сессия берётся из заголовка Authorization: Bearer.
export async function POST(request: Request) {
  const auth = request.headers.get("authorization");
  const token = auth?.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : null;
  if (token) {
    await destroySession(token);
  }
  return Response.json({ ok: true });
}
