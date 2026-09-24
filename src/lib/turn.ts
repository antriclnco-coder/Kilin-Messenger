/*
  ICE-серверы для звонков. STUN узнаёт внешний адрес, но сотовые операторы
  и корпоративные сети часто не пропускают прямое соединение — тогда звук
  идёт через TURN-ретранслятор. Бесплатного общего TURN больше нет, поэтому
  ключи берём из переменных окружения, в порядке приоритета:

    METERED_TURN_DOMAIN + METERED_TURN_API_KEY
      — Metered (metered.ca): домен вида kilin.metered.live и API key
        из панели, временные логины выдаёт их API;
    CLOUDFLARE_TURN_KEY_ID + CLOUDFLARE_TURN_API_TOKEN
      — Cloudflare Realtime TURN: Turn Token ID и API token ключа;
    TURN_URLS + TURN_USERNAME + TURN_CREDENTIAL
      — любой свой TURN (coturn и т. п.), адреса через запятую.

  Ответ кэшируется в памяти функции, чтобы не ходить за логином на каждый звонок.
*/

const STUN: RTCIceServer = {
  urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"],
};

// Старый публичный openrelay: на случай, если ключи не заданы. Скорее всего
// уже не пускает, но и не мешает — сбор кандидатов ограничен по времени.
const LEGACY_OPENRELAY: RTCIceServer = {
  urls: [
    "turn:openrelay.metered.ca:80",
    "turn:openrelay.metered.ca:443",
    "turn:openrelay.metered.ca:443?transport=tcp",
  ],
  username: "openrelayproject",
  credential: "openrelayproject",
};

const TTL_SECONDS = 12 * 60 * 60;
let cache: { servers: RTCIceServer[]; until: number } | null = null;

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

async function fromMetered(): Promise<RTCIceServer[] | null> {
  const domain = process.env.METERED_TURN_DOMAIN?.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const key = process.env.METERED_TURN_API_KEY;
  if (!domain || !key) return null;
  const response = await fetch(
    `https://${domain}/api/v1/turn/credentials?apiKey=${encodeURIComponent(key)}`,
    { cache: "no-store" },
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
      body: JSON.stringify({ ttl: TTL_SECONDS * 2 }),
      cache: "no-store",
    },
  );
  if (!response.ok) throw new Error(`Cloudflare ${response.status}`);
  const data = (await response.json()) as { iceServers: RTCIceServer[] | RTCIceServer };
  return Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
}

function fromEnv(): RTCIceServer[] | null {
  const urls = process.env.TURN_URLS?.split(",").map((url) => url.trim()).filter(Boolean);
  if (!urls?.length) return null;
  return [
    {
      urls,
      username: process.env.TURN_USERNAME ?? "",
      credential: process.env.TURN_CREDENTIAL ?? "",
    },
  ];
}

export async function getIceServers(): Promise<RTCIceServer[]> {
  if (cache && cache.until > Date.now()) return cache.servers;
  let turn: RTCIceServer[] | null = null;
  for (const source of [fromMetered, fromCloudflare, async () => fromEnv()]) {
    try {
      turn = await source();
    } catch {
      turn = null; // провайдер не ответил — пробуем следующий
    }
    if (turn?.length) break;
  }
  const servers = withoutPort53([STUN, ...(turn?.length ? turn : [LEGACY_OPENRELAY])]);
  // Без своих ключей кэшируем ненадолго: вдруг их вот-вот добавят.
  cache = { servers, until: Date.now() + (turn?.length ? TTL_SECONDS : 60) * 1000 };
  return servers;
}
