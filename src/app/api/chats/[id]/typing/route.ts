import { cookies } from "next/headers";
import { getUserFromRequest } from "@/lib/auth";
import { setTyping } from "@/lib/chat-store";

type Ctx = { params: Promise<{ id: string }> };

// Клиент зовёт это, пока пользователь вводит текст; метка живёт 5 секунд
// на сервере, остальным видна через GET сообщений и списка чатов.
export async function POST(request: Request, ctx: Ctx) {
  const cookieStore = await cookies();
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  const { id } = await ctx.params;
  await setTyping(id, user.id);
  return Response.json({ ok: true });
}
