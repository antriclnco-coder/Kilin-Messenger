/*
  Официальный аккаунт «Поддержка» — общие константы для клиента и сервера.
  Технически это обычный пользователь с именем support (оно зарезервировано
  и не может быть занято), чат с ним создаётся каждому автоматически.
*/

export const SUPPORT_USERNAME = "support";
export const SUPPORT_DISPLAY_NAME = "Поддержка";
export const SUPPORT_USER_ID = "support";

export function isSupportUsername(username: string | null | undefined): boolean {
  return username === SUPPORT_USERNAME;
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
