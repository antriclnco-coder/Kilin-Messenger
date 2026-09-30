import { BotApiError, callBotMethod, type Params } from "@/lib/bot-api";
import { verifyBotToken } from "@/lib/bots";
import { clientIp, hitRateLimit } from "@/lib/rate-limit";

/*
  Bot API: /bot/<токен>/<метод>. GET (параметры в строке запроса) и POST
  (JSON, application/x-www-form-urlencoded или multipart/form-data с файлами).
  Ответ всегда JSON: {ok: true, result} или {ok: false, error_code, description}.
  Методы и примеры — docs/bots.md.
*/

type Ctx = { params: Promise<{ token: string; method: string }> };

const MAX_BODY_BYTES = 12 * 1024 * 1024;

function fail(code: number, description: string, parameters?: Record<string, unknown>, headers?: Record<string, string>) {
  return Response.json(
    { ok: false, error_code: code, description, ...(parameters ? { parameters } : {}) },
    { status: code, headers },
  );
}

// Файл из multipart-формы становится data-URL — так его принимают методы sendPhoto и другие.
async function fileToDataUrl(file: File): Promise<string> {
  const bytes = Buffer.from(await file.arrayBuffer());
  return `data:${file.type || "application/octet-stream"};base64,${bytes.toString("base64")}`;
}

async function readParams(request: Request): Promise<Params> {
  const params: Params = {};
  for (const [key, value] of new URL(request.url).searchParams) params[key] = value;
  if (request.method !== "POST") return params;

  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) throw new BotApiError(413, "Запрос слишком большой");
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  if (type.includes("application/json")) {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new BotApiError(400, "Тело запроса — некорректный JSON");
    }
    if (body && typeof body === "object" && !Array.isArray(body)) Object.assign(params, body);
  } else if (type.includes("multipart/form-data")) {
    const form = await request.formData();
    for (const [key, value] of form) params[key] = typeof value === "string" ? value : await fileToDataUrl(value);
  } else if (type.includes("application/x-www-form-urlencoded")) {
    for (const [key, value] of new URLSearchParams(await request.text())) params[key] = value;
  }
  return params;
}

async function handle(request: Request, ctx: Ctx): Promise<Response> {
  const { token, method } = await ctx.params;

  // Перебор токенов: 30 неверных попыток в минуту с одного адреса.
  const found = verifyBotToken(decodeURIComponent(token));
  if (!found) {
    const limited = await hitRateLimit(`bot-bad-token:${clientIp(request)}`, 30, 60);
    if (!limited.ok) {
      return fail(429, "Слишком много неверных токенов", { retry_after: limited.retryAfter }, { "Retry-After": String(limited.retryAfter) });
    }
    return fail(401, "Неверный токен");
  }

  const limited = await hitRateLimit(`bot-api:${found.user.id}`, 60, 1);
  if (!limited.ok) {
    return fail(429, "Слишком много запросов", { retry_after: limited.retryAfter }, { "Retry-After": String(limited.retryAfter) });
  }

  try {
    const params = await readParams(request);
    const result = await callBotMethod(method, params, { ...found, signal: request.signal });
    return Response.json({ ok: true, result });
  } catch (error) {
    if (error instanceof BotApiError) {
      const retry = error.parameters?.retry_after;
      return fail(error.code, error.message, error.parameters, retry ? { "Retry-After": String(retry) } : undefined);
    }
    console.error("[bot-api]", method, error);
    return fail(500, "Внутренняя ошибка сервера");
  }
}

export const GET = handle;
export const POST = handle;
