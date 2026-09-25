import { cookies } from "next/headers";
import { destroySession, SESSION_COOKIE } from "@/lib/auth";

// Веб-версия выходит по cookie, iOS-приложение — по заголовку Authorization.
export async function POST(request: Request) {
  const cookieStore = await cookies();
  const auth = request.headers.get("authorization");
  const bearer = auth?.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : null;
  const token = bearer || cookieStore.get(SESSION_COOKIE)?.value;
  if (token) {
    await destroySession(token);
  }
  cookieStore.delete(SESSION_COOKIE);
  return Response.json({ ok: true });
}
