/*
  Kilin — ИИ-ассистент мессенджера (раньше на этом месте был аккаунт
  «Поддержка»). Технически это обычный пользователь со служебным id и
  логином support: они не меняются, чтобы уже созданные чаты с поддержкой
  у всех пользователей стали чатами с Kilin без переноса данных. Логин
  зарезервирован, чат с Kilin создаётся каждому автоматически.
*/

export const SUPPORT_USERNAME = "support";
export const SUPPORT_DISPLAY_NAME = "Kilin";
export const SUPPORT_USER_ID = "support";

// Профиль ассистента: при каждом старте списка чатов приводится к этому виду
// (так старый профиль «Поддержки» сам превращается в Kilin).
export const ASSISTANT_PROFILE = {
  firstName: "Kilin",
  lastName: "",
  bio: "ИИ-ассистент Kilin. Отвечаю на вопросы, помогаю с текстами, учёбой, кодом и идеями, понимаю фото и голосовые. Подскажу, как пользоваться приложением.",
  avatar: null,
  emoji: "✨",
  color: "#4f46e5",
  gradient: 0,
} as const;

export function isSupportUsername(username: string | null | undefined): boolean {
  return username === SUPPORT_USERNAME;
}

// Личный чат пользователя с Kilin.
export function assistantChatId(userId: string): string {
  return `dm:${[userId, SUPPORT_USER_ID].sort().join(":")}`;
}

export function isAssistantChatId(chatId: string): boolean {
  return chatId.startsWith("dm:") && chatId.split(":").slice(1).includes(SUPPORT_USER_ID);
}

// Как показывать человека в интерфейсе: «Имя Фамилия», если он их указал,
// иначе логин.
export function displayName(
  username: string | null | undefined,
  fullName?: string | null,
): string {
  if (isSupportUsername(username)) return SUPPORT_DISPLAY_NAME;
  return fullName || username || "Пользователь";
}
