import { getUserFromRequest } from "@/lib/auth";
import { invitePreview, joinByInvite } from "@/lib/group-extras";
import { hitRateLimit, tooManyAttempts } from "@/lib/rate-limit";

type Ctx = { params: Promise<{ code: string }> };

// Ссылка-приглашение в группу: GET — что за группа, POST — вступить.
export async function GET(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }
  // Коды не перебрать: 12 случайных символов и лимит попыток.
  const limited = await hitRateLimit(`invite:${user.id}`, 30, 60);
  if (!limited.ok) return tooManyAttempts(limited.retryAfter);

  const { code } = await ctx.params;
  const invite = await invitePreview(code, user.id);
  if (!invite) {
    return Response.json({ error: "Ссылка недействительна — попросите у админа новую" }, { status: 404 });
  }
  return Response.json({ invite });
}

export async function POST(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }
  const limited = await hitRateLimit(`invite:${user.id}`, 30, 60);
  if (!limited.ok) return tooManyAttempts(limited.retryAfter);

  const { code } = await ctx.params;
  const result = await joinByInvite(code, user.id);
  if (!result.ok) {
    return Response.json({ error: result.reason }, { status: 400 });
  }
  return Response.json({ ok: true, chatId: result.chatId });
}
