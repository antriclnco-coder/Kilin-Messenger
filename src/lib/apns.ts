import http2 from "node:http2";
import { createPrivateKey, sign, type KeyObject } from "node:crypto";

/*
  Apple Push Notification service для iOS-приложения.

  Авторизация по ключу .p8 (Certificates, IDs & Profiles → Keys → APNs):
  сервер подписывает JWT (ES256) и шлёт запрос по HTTP/2. Переменные:

    APNS_KEY        содержимое .p8 (переводы строк можно заменить на \n)
    APNS_KEY_ID     Key ID ключа
    APNS_TEAM_ID    Team ID аккаунта разработчика
    APNS_BUNDLE_ID  Bundle ID приложения (topic); по умолчанию — из токена

  Без них отправка молча выключена: веб-push и сам мессенджер работают.
*/

const KEY_ID = process.env.APNS_KEY_ID;
const TEAM_ID = process.env.APNS_TEAM_ID;
const RAW_KEY = process.env.APNS_KEY;
const DEFAULT_TOPIC = process.env.APNS_BUNDLE_ID;

// Apple просит обновлять токен не чаще раза в 20 минут и не реже раза в час.
const JWT_TTL_MS = 50 * 60 * 1000;

let cachedKey: KeyObject | null = null;
let cachedJwt: { token: string; issuedAt: number } | null = null;

export function apnsConfigured(): boolean {
  return Boolean(KEY_ID && TEAM_ID && RAW_KEY);
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function providerToken(): string {
  if (cachedJwt && Date.now() - cachedJwt.issuedAt < JWT_TTL_MS) return cachedJwt.token;
  cachedKey ??= createPrivateKey((RAW_KEY as string).replace(/\\n/g, "\n"));
  const header = base64url(JSON.stringify({ alg: "ES256", kid: KEY_ID }));
  const issuedAt = Date.now();
  const claims = base64url(JSON.stringify({ iss: TEAM_ID, iat: Math.floor(issuedAt / 1000) }));
  // JWT ждёт подпись ECDSA в «сыром» виде r||s, а не в DER.
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), {
    key: cachedKey,
    dsaEncoding: "ieee-p1363",
  });
  const token = `${header}.${claims}.${base64url(signature)}`;
  cachedJwt = { token, issuedAt };
  return token;
}

export type ApnsSendOptions = {
  pushType: "alert" | "voip";
  environment: "sandbox" | "production";
  topic: string; // bundle id приложения; для voip добавляем .voip сами
  collapseId?: string;
  // Для звонков — 0: просроченный вызов доставлять бессмысленно.
  expiration?: number;
  priority?: 5 | 10;
};

export type ApnsResult = { ok: true } | { ok: false; status: number; reason: string };

// Одно долгоживущее HTTP/2-соединение на среду (sandbox/production): Apple
// просит не открывать новое на каждое уведомление — частые подключения она
// может счесть атакой. Соединение переоткрывается само после обрыва
// (error/close/goaway) и закрывается, если им долго не пользовались.
const IDLE_CLOSE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const sessions = new Map<string, http2.ClientHttp2Session>();

function sessionFor(host: string): http2.ClientHttp2Session {
  const existing = sessions.get(host);
  if (existing && !existing.closed && !existing.destroyed) return existing;
  const client = http2.connect(host);
  const drop = () => {
    if (sessions.get(host) === client) sessions.delete(host);
    if (!client.closed && !client.destroyed) client.close();
  };
  client.on("error", drop);
  client.on("close", drop);
  client.on("goaway", drop);
  client.setTimeout(IDLE_CLOSE_MS, drop);
  sessions.set(host, client);
  return client;
}

type Attempt = ApnsResult | { ok: false; status: 0; reason: "ConnectionError" | "Timeout" | "StreamError"; retry: true };

function sendOnce(host: string, headers: http2.OutgoingHttpHeaders, payload: Record<string, unknown>): Promise<Attempt> {
  return new Promise<Attempt>((resolve) => {
    let settled = false;
    let request: http2.ClientHttp2Stream | null = null;
    const finish = (result: Attempt) => {
      if (settled) return;
      settled = true;
      request?.close();
      resolve(result);
    };
    try {
      request = sessionFor(host).request(headers);
    } catch {
      return finish({ ok: false, status: 0, reason: "ConnectionError", retry: true });
    }
    let status = 0;
    let body = "";
    request.setTimeout(REQUEST_TIMEOUT_MS, () => finish({ ok: false, status: 0, reason: "Timeout", retry: true }));
    request.on("response", (responseHeaders) => {
      status = Number(responseHeaders[":status"] ?? 0);
    });
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      if (status === 200) return finish({ ok: true });
      let reason = "Unknown";
      try {
        reason = (JSON.parse(body) as { reason?: string }).reason ?? reason;
      } catch {
        // Пустое тело — оставляем Unknown.
      }
      finish({ ok: false, status, reason });
    });
    request.on("error", () => finish(status === 0 ? { ok: false, status: 0, reason: "StreamError", retry: true } : { ok: false, status, reason: "StreamError" }));
    request.end(JSON.stringify(payload));
  });
}

export async function sendApns(
  deviceToken: string,
  payload: Record<string, unknown>,
  options: ApnsSendOptions,
): Promise<ApnsResult> {
  if (!apnsConfigured()) return { ok: false, status: 0, reason: "NotConfigured" };
  const host =
    options.environment === "production"
      ? "https://api.push.apple.com"
      : "https://api.sandbox.push.apple.com";
  const topicBase = DEFAULT_TOPIC || options.topic;
  const topic = options.pushType === "voip" ? `${topicBase}.voip` : topicBase;

  const headers: http2.OutgoingHttpHeaders = {
    ":method": "POST",
    ":path": `/3/device/${deviceToken}`,
    authorization: `bearer ${providerToken()}`,
    "apns-topic": topic,
    "apns-push-type": options.pushType,
    "apns-priority": String(options.priority ?? 10),
    "content-type": "application/json",
  };
  if (options.expiration !== undefined) headers["apns-expiration"] = String(options.expiration);
  if (options.collapseId) headers["apns-collapse-id"] = options.collapseId.slice(0, 64);

  // Соединение могло оборваться, пока стояло без дела, — один повтор на новом.
  let result = await sendOnce(host, headers, payload);
  if (!result.ok && "retry" in result) result = await sendOnce(host, headers, payload);
  if (!result.ok && "retry" in result) return { ok: false, status: result.status, reason: result.reason };
  return result;
}

// Токен больше недействителен: приложение удалено или токен от другой среды.
export function isDeadToken(result: ApnsResult): boolean {
  return (
    !result.ok &&
    (result.status === 410 ||
      result.reason === "BadDeviceToken" ||
      result.reason === "Unregistered" ||
      result.reason === "DeviceTokenNotForTopic")
  );
}
