import { botFile } from "@/lib/bot-api";
import { verifyBotToken } from "@/lib/bots";
import { clientIp, hitRateLimit } from "@/lib/rate-limit";

type Ctx = { params: Promise<{ token: string; fileId: string }> };

// Скачать файл по file_path из getFile: /bot/<токен>/file/<file_id>.
export async function GET(request: Request, ctx: Ctx) {
  const { token, fileId } = await ctx.params;
  const found = verifyBotToken(decodeURIComponent(token));
  if (!found) {
    const limited = await hitRateLimit(`bot-bad-token:${clientIp(request)}`, 30, 60);
    const code = limited.ok ? 401 : 429;
    return Response.json(
      { ok: false, error_code: code, description: limited.ok ? "Неверный токен" : "Слишком много неверных токенов" },
      { status: code },
    );
  }
  const file = botFile(found.user.id, fileId);
  if (!file) return Response.json({ ok: false, error_code: 404, description: "Файл не найден" }, { status: 404 });
  const bytes = new Uint8Array(file.data.buffer as ArrayBuffer, file.data.byteOffset, file.data.byteLength);
  return new Response(bytes, {
    headers: {
      "Content-Type": file.mime,
      "Content-Length": String(bytes.length),
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
}
