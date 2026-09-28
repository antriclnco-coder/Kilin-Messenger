/*
  Ограничение попыток: не больше `limit` за окно `windowSeconds` на ключ.
  Счётчики — в памяти процесса (служба одна; на globalThis: Next может
  загрузить модуль несколькими копиями).
*/

type Bucket = { count: number; resetAt: number };
const globalStore = globalThis as typeof globalThis & { __kilinRate?: Map<string, Bucket> };
const buckets: Map<string, Bucket> = (globalStore.__kilinRate ??= new Map());

export async function hitRateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<{ ok: true } | { ok: false; retryAfter: number }> {
  const now = Date.now();
  for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
  const bucket = buckets.get(key) ?? { count: 0, resetAt: now + windowSeconds * 1000 };
  bucket.count += 1;
  buckets.set(key, bucket);
  return bucket.count > limit
    ? { ok: false, retryAfter: Math.ceil((bucket.resetAt - now) / 1000) }
    : { ok: true };
}

// Адрес клиента за прокси (nginx) — первый в X-Forwarded-For.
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
