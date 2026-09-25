import { getUserFromRequest } from "@/lib/auth";
import { setTranscript } from "@/lib/chat-extras";

type Ctx = { params: Promise<{ id: string; messageId: string }> };

// Расшифровка голосового, сделанная на устройстве: { text }.
export async function POST(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  let body: { text?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }

  const { id, messageId } = await ctx.params;
  const result = await setTranscript(id, messageId, user.id, body.text ?? "");
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  return Response.json({ ok: true });
}
