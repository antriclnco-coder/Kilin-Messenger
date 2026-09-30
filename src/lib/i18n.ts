/*
  Языки интерфейса. Приложение шлёт язык заголовком `Accept-Language` (`uk`, `en`, `pt-BR`…),
  сервер берёт из него первый поддерживаемый. Без заголовка (боты, браузер, старые сборки) —
  русский, как раньше.

  Что сервер переводит сам: тексты, которые он пишет в базу или в push (системные уведомления,
  ответы Kilin про лимиты). Сообщения об ошибках остаются русскими: приложение переводит их
  по своему каталогу строк (`ios-app/Shared/Localizable.xcstrings`, ключ — русский текст).
*/

export const LANGS = ["ru", "uk", "en", "de", "es", "fr", "pt", "it", "tr", "pl"] as const;
export type Lang = (typeof LANGS)[number];
export const DEFAULT_LANG: Lang = "ru";

// Как называть язык в подсказке нейросети.
export const LANG_NAMES: Record<Lang, string> = {
  ru: "русский",
  uk: "украинский",
  en: "английский",
  de: "немецкий",
  es: "испанский",
  fr: "французский",
  pt: "португальский",
  it: "итальянский",
  tr: "турецкий",
  pl: "польский",
};

export type Localized = Record<Lang, string>;

// Первый поддерживаемый язык из заголовка Accept-Language («uk-UA,en;q=0.8») или null.
export function parseLang(header: string | null | undefined): Lang | null {
  if (!header) return null;
  const tags = header
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.trim().split(";");
      const quality = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      return { tag: tag.trim().toLowerCase(), q: quality ? Number(quality.slice(2)) : 1 };
    })
    .filter((item) => item.tag && item.tag !== "*" && Number.isFinite(item.q) && item.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { tag } of tags) {
    const primary = tag.split("-")[0];
    if ((LANGS as readonly string[]).includes(primary)) return primary as Lang;
  }
  return null;
}

export function langOf(request: Request): Lang {
  return parseLang(request.headers.get("accept-language")) ?? DEFAULT_LANG;
}

// Подстановка {0}, {1}… в шаблон.
export function fill(template: string, ...args: (string | number)[]): string {
  return template.replace(/\{(\d+)\}/g, (_, index: string) => String(args[Number(index)] ?? ""));
}

// «Неизвестное устройство» — подпись сеанса без сведений об устройстве.
export const UNKNOWN_DEVICE: Localized = {
  ru: "неизвестное устройство",
  uk: "невідомий пристрій",
  en: "unknown device",
  de: "unbekanntes Gerät",
  es: "dispositivo desconocido",
  fr: "appareil inconnu",
  pt: "dispositivo desconhecido",
  it: "dispositivo sconosciuto",
  tr: "bilinmeyen cihaz",
  pl: "nieznane urządzenie",
};
