// Палитра и правила аватарок — общий источник для клиента и сервера.
export const AVATAR_COLORS = [
  "#2563eb",
  "#dc2626",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#db2777",
  "#0d9488",
  "#475569",
] as const;

// Готовые градиенты; в базе хранится индекс.
export const AVATAR_GRADIENTS = [
  "linear-gradient(135deg, #667eea, #764ba2)",
  "linear-gradient(135deg, #f093fb, #f5576c)",
  "linear-gradient(135deg, #4facfe, #00f2fe)",
  "linear-gradient(135deg, #43e97b, #38f9d7)",
  "linear-gradient(135deg, #fa709a, #fee140)",
  "linear-gradient(135deg, #30cfd0, #330867)",
] as const;

// Набор смайликов для выбора в редакторе.
export const AVATAR_EMOJI = [
  "😀", "😎", "🤓", "🥳", "😇", "🤩",
  "🦊", "🐱", "🐼", "🐸", "🐵", "🦄",
  "🚀", "⭐", "🔥", "⚡", "🌈", "🎮",
  "🎧", "🍕", "🌵", "🐳", "🦋", "🍀",
] as const;

export const MAX_BIO_LENGTH = 280;
export const MAX_AVATAR_BYTES = 300_000; // ~300КБ data-URL после сжатия

export type AvatarValue = {
  avatar: string | null; // фото (data-URL)
  emoji: string | null; // смайлик
  color: string | null; // свой цвет фона из палитры
  gradient: number | null; // индекс готового градиента
};

export function isAvatarColor(color: string): boolean {
  return (AVATAR_COLORS as readonly string[]).includes(color);
}

// SVG — это документ со скриптами, а не просто картинка: iOS его всё равно
// не показывает, а открытый в браузере он мог бы выполнить чужой код.
export function isScriptableImage(dataUrl: string): boolean {
  return /^data:image\/svg/i.test(dataUrl);
}

export function isAvatarDataUrl(avatar: string): boolean {
  return avatar.startsWith("data:image/") && !isScriptableImage(avatar) && avatar.length <= MAX_AVATAR_BYTES;
}

// Один графемный эмодзи (флаги/кожа состоят из нескольких кодпоинтов).
export function isAvatarEmoji(emoji: string): boolean {
  const chars = Array.from(emoji);
  return chars.length >= 1 && chars.length <= 3 && /\p{Extended_Pictographic}/u.test(emoji);
}

export function isAvatarGradientIndex(index: number): boolean {
  return Number.isInteger(index) && index >= 0 && index < AVATAR_GRADIENTS.length;
}

// CSS-фон аватарки: градиент важнее цвета, иначе null (инициалы на дефолте).
export function avatarBackground(color: string | null, gradient: number | null): string | null {
  if (gradient !== null && isAvatarGradientIndex(gradient)) {
    return AVATAR_GRADIENTS[gradient];
  }
  return color ?? null;
}
