import { getUserFromRequest } from "@/lib/auth";
import { getMessageMedia } from "@/lib/chat-store";

type Ctx = { params: Promise<{ id: string; messageId: string }> };

// Файл вложения. В базе он лежит data-URL'ом; отдаём байтами, чтобы браузер
// закэшировал его один раз, а не получал заново с каждым опросом ленты.
export async function GET(request: Request, ctx: Ctx) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return Response.json({ error: "Требуется вход" }, { status: 401 });
  }

  const { id, messageId } = await ctx.params;
  const media = await getMessageMedia(id, messageId, user.id);
  const match = media?.dataUrl.match(/^data:([^;,]+)(;base64)?,([\s\S]*)$/);
  if (!media || !match) {
    return Response.json({ error: "Файл не найден" }, { status: 404 });
  }

  const [, contentType, base64, payload] = match;
  const bytes = base64 ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload));
  const headers = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    // Вложение сообщения не меняется (правка трогает только текст), а
    // удалённое просто перестаёт отдаваться — кэшируем навсегда.
    "Cache-Control": "private, max-age=31536000, immutable",
    // Содержимое прислал пользователь: не угадывать тип и ничего не исполнять,
    // даже если файл откроют в браузере.
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };

  // Safari играет видео и аудио только с поддержкой Range: сначала просит
  // bytes=0-1 и без ответа 206 показывает перечёркнутый плеер.
  const range = request.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (range && (range[1] || range[2])) {
    const size = bytes.length;
    let start = range[1] ? Number(range[1]) : size - Number(range[2]);
    let end = range[1] && range[2] ? Number(range[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(end, size - 1);
    if (start > end) {
      return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
    const chunk = bytes.subarray(start, end + 1);
    return new Response(chunk, {
      status: 206,
      headers: {
        ...headers,
        "Content-Length": String(chunk.length),
        "Content-Range": `bytes ${start}-${end}/${size}`,
      },
    });
  }

  return new Response(bytes, { headers: { ...headers, "Content-Length": String(bytes.length) } });
}
