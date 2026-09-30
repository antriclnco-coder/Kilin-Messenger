import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import zlib from "node:zlib";

/*
  Интернет для Kilin — свой «браузер» на сервере, без ключей и платных API.

  web_search — поиск: HTML-выдача DuckDuckGo, если она пуста или закрыта —
  Bing, затем Mojeek, в конце — поиск Википедии (JSON). Разбираем выдачу
  сами, без сторонних библиотек.
  open_url — открыть страницу и вынуть из неё читаемый текст (HTML → текст,
  JSON, XML, простой текст), с учётом кодировки (windows-1251 и т. п.).

  Безопасность: сервер не ходит во внутреннюю сеть (localhost, 10.x,
  192.168.x, метаданные облака…). Адрес проверяется после разрешения DNS,
  прямо в момент подключения (свой lookup), и на каждом редиректе — так
  подмена DNS между проверкой и запросом не помогает. Порты — только
  80/443/8080/8443. Ответ — не больше 3 МБ, время — 15 с.

  Выключить: KILIN_AI_WEB=0 в .env.
*/

export function webToolsEnabled(): boolean {
  return process.env.KILIN_AI_WEB?.trim() !== "0";
}

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
const TIMEOUT_MS = 15_000;
const MAX_BYTES = 3_000_000;
const MAX_REDIRECTS = 5;
const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);
export const MAX_PAGE_CHARS = 12_000;
const MAX_RESULTS = 8;

/* ---------- Сеть: только публичные адреса ---------- */

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(address, prefix, "ipv6");
}

export function isPublicAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  if (family === 6) {
    // IPv4, упакованный в IPv6 (::ffff:10.0.0.1), проверяем как IPv4.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return isPublicAddress(mapped[1]);
    return !blocked.check(address, "ipv6");
  }
  return false;
}

export class WebError extends Error {}

type LookupAddress = { address: string; family: number };

// DNS с проверкой: хоть один адрес внутренний — не подключаемся вовсе.
function safeLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
): void {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "");
    const list = addresses as LookupAddress[];
    if (list.length === 0 || list.some((a) => !isPublicAddress(a.address))) {
      return callback(Object.assign(new Error("Адрес во внутренней сети — открыть нельзя"), { code: "EBLOCKED" }), "");
    }
    if (options.all) return callback(null, list);
    callback(null, list[0].address, list[0].family);
  });
}

function checkUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WebError("Некорректная ссылка");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new WebError("Открываются только ссылки http и https");
  if (url.username || url.password) throw new WebError("Ссылки с логином и паролем не открываются");
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  if (!ALLOWED_PORTS.has(port)) throw new WebError("Этот порт открыть нельзя");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) && !isPublicAddress(host)) throw new WebError("Адрес во внутренней сети — открыть нельзя");
  if (/^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(host)) {
    throw new WebError("Адрес во внутренней сети — открыть нельзя");
  }
  return url;
}

type Fetched = { url: string; status: number; contentType: string; body: Buffer };

// Своё тело запроса (вебхуки ботов): тип, тело и дополнительные заголовки.
type CustomBody = { contentType: string; body: string; headers?: Record<string, string> };

function requestOnce(
  url: URL,
  signal: AbortSignal,
  method: "GET" | "POST",
  form?: string,
  custom?: CustomBody,
): Promise<Fetched & { location?: string }> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const headers: Record<string, string> = {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5",
      "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.7",
      "Accept-Encoding": "gzip, deflate, br",
    };
    if (form !== undefined) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      headers["Content-Length"] = String(Buffer.byteLength(form));
    }
    if (custom) {
      Object.assign(headers, custom.headers ?? {});
      headers["Content-Type"] = custom.contentType;
      headers["Content-Length"] = String(Buffer.byteLength(custom.body));
    }
    const req = client.request(url, { method, headers, lookup: safeLookup, signal }, (res) => {
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (status >= 300 && status < 400 && location) {
        res.resume();
        resolve({ url: url.toString(), status, contentType: "", body: Buffer.alloc(0), location });
        return;
      }
      const encoding = String(res.headers["content-encoding"] ?? "").toLowerCase();
      const stream =
        encoding === "gzip" || encoding === "x-gzip"
          ? res.pipe(zlib.createGunzip())
          : encoding === "deflate"
            ? res.pipe(zlib.createInflate())
            : encoding === "br"
              ? res.pipe(zlib.createBrotliDecompress())
              : res;
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          // Длинную страницу обрезаем: начала хватает, чтобы понять суть.
          stream.destroy();
          res.destroy();
          resolve({ url: url.toString(), status, contentType: String(res.headers["content-type"] ?? ""), body: Buffer.concat(chunks) });
          return;
        }
        chunks.push(chunk);
      });
      stream.on("end", () =>
        resolve({ url: url.toString(), status, contentType: String(res.headers["content-type"] ?? ""), body: Buffer.concat(chunks) }),
      );
      stream.on("error", (error) => reject(error));
    });
    req.on("error", reject);
    if (form !== undefined) req.write(form);
    if (custom) req.write(custom.body);
    req.end();
  });
}

// GET (или POST формы) с ручными редиректами: каждый новый адрес проверяется заново.
export async function fetchPublic(
  raw: string,
  outer?: AbortSignal,
  options: { method?: "GET" | "POST"; form?: string } = {},
): Promise<Fetched> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = outer ? AbortSignal.any([outer, timeout]) : timeout;
  let url = checkUrl(raw);
  let method = options.method ?? "GET";
  let form = options.form;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let result: Fetched & { location?: string };
    try {
      result = await requestOnce(url, signal, method, form);
    } catch (error) {
      if (outer?.aborted) throw error;
      if (timeout.aborted) throw new WebError("Сайт не ответил за 15 секунд");
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EBLOCKED") throw new WebError("Адрес во внутренней сети — открыть нельзя");
      if (code === "ENOTFOUND" || code === "EAI_AGAIN") throw new WebError("Сайт не найден — проверьте адрес");
      throw new WebError("Не удалось открыть страницу");
    }
    if (!result.location) return result;
    url = checkUrl(new URL(result.location, url).toString());
    method = "GET";
    form = undefined;
  }
  throw new WebError("Слишком много перенаправлений");
}

// POST с телом на публичный адрес (вебхук бота). Редиректы не идём: ответ
// 3xx считается ошибкой. Внутренние адреса закрыты так же, как для страниц.
export async function postPublic(
  raw: string,
  body: string,
  contentType: string,
  headers: Record<string, string> = {},
  timeoutMs = 10_000,
): Promise<{ status: number }> {
  const url = checkUrl(raw);
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const result = await requestOnce(url, signal, "POST", undefined, { contentType, body, headers });
    return { status: result.status };
  } catch (error) {
    if (signal.aborted) throw new WebError("Сервер бота не ответил вовремя");
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EBLOCKED") throw new WebError("Адрес во внутренней сети — вебхук туда не отправить");
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") throw new WebError("Сервер бота не найден");
    throw new WebError("Не удалось соединиться с сервером бота");
  }
}

// Проверка адреса вебхука без запроса: https, публичный адрес, разрешённый порт.
export function checkPublicUrl(raw: string): { ok: true; url: URL } | { ok: false; reason: string } {
  try {
    return { ok: true, url: checkUrl(raw) };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "Некорректный адрес" };
  }
}

/* ---------- HTML → текст ---------- */

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  laquo: "«",
  raquo: "»",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  times: "×",
  minus: "−",
  bull: "•",
  middot: "·",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  bdquo: "„",
  euro: "€",
  rub: "₽",
  shy: "",
  thinsp: " ",
  ensp: " ",
  emsp: " ",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity[0] === "#") {
      const code = entity[1] === "x" || entity[1] === "X" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
}

function charsetOf(contentType: string, body: Buffer): string {
  const header = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  if (header) return header.toLowerCase();
  const head = body.subarray(0, 4096).toString("latin1");
  const meta = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  return (meta ?? "utf-8").toLowerCase();
}

function decodeBody(contentType: string, body: Buffer): string {
  const charset = charsetOf(contentType, body);
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

export type PageText = { title: string; description: string; text: string; links: { text: string; url: string }[] };

export function htmlToText(html: string, baseUrl: string): PageText {
  const title = stripTags(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "");
  const description = decodeEntities(
    /<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]*content=["']([^"']*)["']/i.exec(html)?.[1] ??
      /<meta[^>]+content=["']([^"']*)["'][^>]*(?:name|property)=["'](?:description|og:description)["']/i.exec(html)?.[1] ??
      "",
  ).trim();

  let body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  // Основное содержимое, если страница его размечает.
  const main = /<(main|article)[^>]*>([\s\S]*?)<\/\1>/i.exec(body)?.[2];
  if (main && stripTags(main).length > 400) body = main;

  body = body
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|canvas|form|select|button)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(nav|footer|aside)[^>]*>[\s\S]*?<\/\1>/gi, " ");

  const links: { text: string; url: string }[] = [];
  const seen = new Set<string>();
  for (const match of body.matchAll(/<a\s[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const text = stripTags(match[2]);
    if (text.length < 3 || links.length >= 40) continue;
    try {
      const url = new URL(decodeEntities(match[1]), baseUrl);
      if ((url.protocol === "http:" || url.protocol === "https:") && !seen.has(url.href)) {
        seen.add(url.href);
        links.push({ text: text.slice(0, 80), url: url.href });
      }
    } catch {
      // Кривая ссылка — пропускаем.
    }
  }

  const text = decodeEntities(
    body
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<li[^>]*>/gi, "\n• ")
      .replace(/<h([1-6])[^>]*>/gi, "\n\n## ")
      .replace(/<\/(p|div|section|article|h[1-6]|ul|ol|table|tr|blockquote|pre|header|main)>/gi, "\n")
      .replace(/<(td|th)[^>]*>/gi, " | ")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { title, description, text, links };
}

/* ---------- open_url ---------- */

export async function openUrl(raw: string, signal?: AbortSignal): Promise<string> {
  const page = await fetchPublic(raw.trim(), signal);
  const type = page.contentType.toLowerCase();
  if (page.status >= 400) {
    throw new WebError(page.status === 404 ? "Страница не найдена (404)" : `Сайт ответил ошибкой ${page.status}`);
  }
  if (type.includes("pdf")) throw new WebError("Это PDF — такие файлы Kilin пока не читает");
  if (type.startsWith("image/") || type.startsWith("video/") || type.startsWith("audio/")) {
    throw new WebError("По ссылке не текст, а медиафайл");
  }
  const decoded = decodeBody(type, page.body);
  let out: string;
  if (type.includes("html") || /^\s*<(!doctype html|html)/i.test(decoded)) {
    const parsed = htmlToText(decoded, page.url);
    const parts = [`Адрес: ${page.url}`];
    if (parsed.title) parts.push(`Заголовок: ${parsed.title}`);
    if (parsed.description) parts.push(`Описание: ${parsed.description}`);
    parts.push("", parsed.text || "(на странице нет текста — возможно, она собирается скриптами)");
    out = parts.join("\n");
    if (out.length < MAX_PAGE_CHARS - 1500 && parsed.links.length > 0) {
      out += "\n\nСсылки на странице:\n" + parsed.links.slice(0, 25).map((l) => `- ${l.text} — ${l.url}`).join("\n");
    }
  } else {
    out = `Адрес: ${page.url}\n\n${decoded.trim()}`;
  }
  return out.length > MAX_PAGE_CHARS ? out.slice(0, MAX_PAGE_CHARS) + "\n…(страница обрезана)" : out;
}

/* ---------- web_search ---------- */

export type SearchResult = { title: string; url: string; snippet: string };

// Ссылка из выдачи — к настоящему адресу (DuckDuckGo и Bing заворачивают свои).
function unwrapLink(href: string, base: string): string | null {
  let url: URL;
  try {
    url = new URL(decodeEntities(href), base);
  } catch {
    return null;
  }
  if (url.hostname.endsWith("duckduckgo.com") && url.pathname.startsWith("/l/")) {
    const target = url.searchParams.get("uddg");
    return target ? unwrapLink(target, base) : null;
  }
  if (url.hostname.endsWith("bing.com") && url.pathname.startsWith("/ck/")) {
    const u = url.searchParams.get("u");
    if (u?.startsWith("a1")) {
      try {
        return unwrapLink(Buffer.from(u.slice(2), "base64url").toString("utf8"), base);
      } catch {
        return null;
      }
    }
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (/(^|\.)(duckduckgo\.com|bing\.com|mojeek\.com)$/.test(url.hostname)) return null;
  return url.href;
}

function collect(results: SearchResult[], title: string, href: string, snippet: string, base: string): void {
  const url = unwrapLink(href, base);
  const cleanTitle = stripTags(title);
  if (!url || !cleanTitle || results.some((r) => r.url === url)) return;
  results.push({ title: cleanTitle.slice(0, 200), url, snippet: stripTags(snippet).slice(0, 400) });
}

export function parseDuckDuckGo(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  // Разрез перед каждым блоком результата: его открывающий тег остаётся в блоке.
  const blocks = html.split(/(?=<div[^>]+class="[^"]*\bresult\b)/i).slice(1);
  for (const block of blocks) {
    const opening = /^<div[^>]*>/i.exec(block)?.[0] ?? "";
    if (/result--ad\b/.test(opening)) continue;
    const link = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block) ??
      /<a[^>]+href="([^"]+)"[^>]*class="[^"]*result__a[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!link) continue;
    const snippet = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(a|div|td)>/i.exec(block)?.[1] ?? "";
    collect(results, link[2], link[1], snippet, "https://duckduckgo.com/");
    if (results.length >= MAX_RESULTS) break;
  }
  return results;
}

export function parseBing(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const blocks = html.split(/<li[^>]+class="[^"]*\bb_algo\b[^"]*"/i).slice(1);
  for (const block of blocks) {
    const link = /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!link) continue;
    const snippet =
      /<p[^>]*class="[^"]*b_lineclamp[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] ??
      /<div[^>]+class="[^"]*b_caption[^"]*"[^>]*>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] ??
      "";
    collect(results, link[2], link[1], snippet, "https://www.bing.com/");
    if (results.length >= MAX_RESULTS) break;
  }
  return results;
}

export function parseMojeek(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const list = /<ul[^>]+class="[^"]*results-standard[^"]*"[^>]*>([\s\S]*?)<\/ul>/i.exec(html)?.[1] ?? html;
  for (const block of list.split(/<li[\s>]/i).slice(1)) {
    const link =
      /<h2[^>]*>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block) ??
      /<a[^>]+class="[^"]*\btitle\b[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!link) continue;
    const snippet = /<p[^>]+class="[^"]*\bs\b[^"]*"[^>]*>([\s\S]*?)<\/p>/i.exec(block)?.[1] ?? "";
    collect(results, link[2], link[1], snippet, "https://www.mojeek.com/");
    if (results.length >= MAX_RESULTS) break;
  }
  return results;
}

async function searchWikipedia(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const lang = /[а-яё]/i.test(query) ? "ru" : "en";
  const url = `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=5&srsearch=${encodeURIComponent(query)}`;
  const page = await fetchPublic(url, signal);
  const json = JSON.parse(decodeBody(page.contentType, page.body)) as {
    query?: { search?: { title: string; snippet: string }[] };
  };
  return (json.query?.search ?? []).map((item) => ({
    title: item.title,
    url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, "_"))}`,
    snippet: stripTags(item.snippet),
  }));
}

type Engine = { name: string; run: (query: string, signal?: AbortSignal) => Promise<SearchResult[]> };

const ENGINES: Engine[] = [
  {
    name: "duckduckgo",
    run: async (query, signal) => {
      const page = await fetchPublic("https://html.duckduckgo.com/html/", signal, {
        method: "POST",
        form: new URLSearchParams({ q: query, kl: "ru-ru" }).toString(),
      });
      return page.status === 200 ? parseDuckDuckGo(decodeBody(page.contentType, page.body)) : [];
    },
  },
  {
    name: "bing",
    run: async (query, signal) => {
      const page = await fetchPublic(`https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=ru&cc=RU`, signal);
      return page.status === 200 ? parseBing(decodeBody(page.contentType, page.body)) : [];
    },
  },
  {
    name: "mojeek",
    run: async (query, signal) => {
      const page = await fetchPublic(`https://www.mojeek.com/search?q=${encodeURIComponent(query)}`, signal);
      return page.status === 200 ? parseMojeek(decodeBody(page.contentType, page.body)) : [];
    },
  },
  { name: "wikipedia", run: searchWikipedia },
];

// Поисковик, который недавно отказал (капча, блок), какое-то время не трогаем.
const cooldown = new Map<string, number>();
const COOLDOWN_MS = 10 * 60_000;

export async function webSearch(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const q = query.trim().slice(0, 300);
  if (!q) throw new WebError("Пустой запрос");
  for (const engine of ENGINES) {
    if ((cooldown.get(engine.name) ?? 0) > Date.now()) continue;
    try {
      const results = await engine.run(q, signal);
      if (results.length > 0) return results.slice(0, MAX_RESULTS);
      // Пусто у настоящей выдачи бывает редко — чаще это капча: пробуем следующий.
      if (engine.name !== "wikipedia") cooldown.set(engine.name, Date.now() + COOLDOWN_MS / 5);
    } catch (error) {
      if (signal?.aborted) throw error;
      cooldown.set(engine.name, Date.now() + COOLDOWN_MS);
    }
  }
  return [];
}

export function formatSearchResults(query: string, results: SearchResult[]): string {
  if (results.length === 0) return `По запросу «${query}» ничего не нашлось. Попробуй переформулировать запрос.`;
  return [
    `Результаты поиска по запросу «${query}»:`,
    ...results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ""}`),
    "",
    "Чтобы прочитать страницу целиком, вызови open_url.",
  ].join("\n");
}
