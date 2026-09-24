import { redisCommand, redisEnabled } from "./db";

/*
  Ограничение попыток: не больше `limit` за окно `windowSeconds` на ключ.
  С Redis счётчик общий для всех инстансов, без него — в памяти процесса
  (на globalThis: Next может загрузить модуль несколькими копиями).
*/

type Bucket = { count: number; resetAt: number };
const globalStore = globalThis as typeof globalThis & { __kilinRate?: Map<string, Bucket> };
const buckets: Map<string, Bucket> = (globalStore.__kilinRate ??= new Map());

export async function hitRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<{ ok: true } | { ok: false; retryAfter: number }> {
  if (redisEnabled) {
    const redisKey = `kilin:rate:${key}`;
    try {
      const [, count, ttl] = (await redisCommand([
        ["SET", redisKey, "0", "EX", String(windowSeconds), "NX"],
        ["INCR", redisKey],
        ["TTL", redisKey],
      ])) as [unknown, number, number];
      return count > limit ? { ok: false, retryAfter: Math.max(1, ttl) } : { ok: true };
    } catch {
      // Redis недоступен — вход не блокируем.
      return { ok: true };
    }
  }

  const now = Date.now();
  for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
  const bucket = buckets.get(key) ?? { count: 0, resetAt: now + windowSeconds * 1000 };
  bucket.count += 1;
  buckets.set(key, bucket);
  return bucket.count > limit
    ? { ok: false, retryAfter: Math.ceil((bucket.resetAt - now) / 1000) }
    : { ok: true };
}

// Адрес клиента за прокси (nginx, Vercel) — первый в X-Forwarded-For.
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip") || "unknown";
}

export function tooManyAttempts(retryAfter: number): Response {
  const minutes = Math.ceil(retryAfter / 60);
  return Response.json(
    { error: `Слишком много попыток. Попробуйте через ${minutes} мин.` },
    { status: 429, headers: { "Retry-After": String(retryAfter) } },
  );
}
