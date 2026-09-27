import { createHmac } from "node:crypto";

/*
  ICE-серверы для звонков. STUN узнаёт внешний адрес, но сотовые операторы
  и корпоративные сети часто не пропускают прямое соединение — тогда звук
  идёт через TURN-ретранслятор.

  Основной — свой coturn на сервере Kilin (его ставит deploy/install.sh):
    TURN_URLS      — адреса через запятую (turn:IP:3478?transport=udp,…);
    TURN_SECRET    — общий секрет coturn (use-auth-secret): каждому человеку
                     выдаётся свой временный логин на сутки, как в TURN REST API;
    TURN_USERNAME + TURN_CREDENTIAL — постоянный логин, если секрета нет.
  С него же берётся STUN (тот же порт 3478), так что весь путь звонка —
  сигналинг, STUN и ретрансляция — идёт через наш сервер.

  Запасные провайдеры (добавляются к своему, если заданы):
    METERED_TURN_DOMAIN + METERED_TURN_API_KEY — Metered (metered.ca);
    CLOUDFLARE_TURN_KEY_ID + CLOUDFLARE_TURN_API_TOKEN — Cloudflare Realtime TURN.

  TURN_FORCE_RELAY=1 — звук только через ретранслятор, без прямого
  соединения устройств (скрывает адреса собеседников, но добавляет задержку).
*/

export type IceConfig = {
  iceServers: RTCIceServer[];
  // Приложение применяет, если поле есть; старые сборки его не читают.
  iceTransportPolicy?: "relay";
};

// Публичный STUN — запасной, если свой TURN не настроен или недоступен.
const PUBLIC_STUN = ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"];

// Временный логин живёт сутки: звонок, начатый перед полуночью, не оборвётся.
const CREDENTIAL_TTL_SECONDS = 24 * 60 * 60;
const PROVIDER_TTL_SECONDS = 12 * 60 * 60;
let providerCache: { servers: RTCIceServer[]; until: number } | null = null;

// Порт 53 браузеры не открывают (Firefox висит на нём до таймаута).
function withoutPort53(servers: RTCIceServer[]): RTCIceServer[] {
  return servers
    .map((server) => {
      const urls = (Array.isArray(server.urls) ? server.urls : [server.urls]).filter(
        (url) => !/:53(\?|$)/.test(url),
      );
      return { ...server, urls };
    })
    .filter((server) => server.urls.length > 0);
}

function ownTurnUrls(): string[] {
  return (process.env.TURN_URLS ?? "")
    .split(",")
    .map((url) => url.trim())
    .filter((url) => /^turns?:/.test(url));
}

// turn:1.2.3.4:3478?transport=udp → stun:1.2.3.4:3478 (coturn отвечает и на STUN).
function ownStunUrls(turnUrls: string[]): string[] {
  const stun = turnUrls
    .filter((url) => url.startsWith("turn:"))
    .map((url) => url.replace(/^turn:/, "stun:").replace(/\?.*$/, ""));
  return [...new Set(stun)];
}

// Логин по схеме TURN REST API: «срок:кто», пароль — HMAC-SHA1 от логина.
export function turnRestCredential(secret: string, userId: string, now = Date.now()) {
  const expires = Math.floor(now / 1000) + CREDENTIAL_TTL_SECONDS;
  const username = `${expires}:${userId}`;
  const credential = createHmac("sha1", secret).update(username).digest("base64");
  return { username, credential };
}

function fromOwnTurn(userId: string): RTCIceServer[] {
  const urls = ownTurnUrls();
  if (!urls.length) return [];
  const secret = process.env.TURN_SECRET?.trim();
  if (secret) return [{ urls, ...turnRestCredential(secret, userId) }];
  return [{ urls, username: process.env.TURN_USERNAME ?? "", credential: process.env.TURN_CREDENTIAL ?? "" }];
}

async function fromMetered(): Promise<RTCIceServer[] | null> {
  const domain = process.env.METERED_TURN_DOMAIN?.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const key = process.env.METERED_TURN_API_KEY;
  if (!domain || !key) return null;
  const response = await fetch(
    `https://${domain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(key)}`,
    { cache: "no-store", signal: AbortSignal.timeout(5000) },
  );
  if (!response.ok) throw new Error(`Metered ${response.status}`);
  return (await response.json()) as RTCIceServer[];
}

async function fromCloudflare(): Promise<RTCIceServer[] | null> {
  const keyId = process.env.CLOUDFLARE_TURN_KEY_ID;
  const token = process.env.CLOUDFLARE_TURN_API_TOKEN;
  if (!keyId || !token) return null;
  const response = await fetch(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ttl: PROVIDER_TTL_SECONDS * 2 }),
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    },
  );
  if (!response.ok) throw new Error(`Cloudflare ${response.status}`);
  const data = (await response.json()) as { iceServers: RTCIceServer[] | RTCIceServer };
  return Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
}

// Запасной провайдер: логины у него общие, поэтому ответ кэшируется.
async function fromProvider(): Promise<RTCIceServer[]> {
  if (providerCache && providerCache.until > Date.now()) return providerCache.servers;
  let servers: RTCIceServer[] = [];
  let configured = false;
  for (const source of [fromMetered, fromCloudflare]) {
    try {
      const result = await source();
      if (result === null) continue;
      configured = true;
      if (result.length) {
        servers = result;
        break;
      }
    } catch {
      configured = true; // провайдер не ответил — пробуем следующий
    }
  }
  // Ключей нет — кэшировать нечего; провайдер не ответил — повторим через минуту.
  if (configured) {
    providerCache = { servers, until: Date.now() + (servers.length ? PROVIDER_TTL_SECONDS : 60) * 1000 };
  }
  return servers;
}

export async function getIceConfig(userId: string): Promise<IceConfig> {
  const own = fromOwnTurn(userId);
  const provider = await fromProvider();
  const stun: RTCIceServer = { urls: [...ownStunUrls(ownTurnUrls()), ...PUBLIC_STUN] };
  const iceServers = withoutPort53([stun, ...own, ...provider]);
  const hasRelay = own.length > 0 || provider.length > 0;
  return process.env.TURN_FORCE_RELAY === "1" && hasRelay
    ? { iceServers, iceTransportPolicy: "relay" }
    : { iceServers };
}
