/*
  «Избранное» — личный чат с самим собой для заметок и пересланного.
  Как и чат с поддержкой, создаётся каждому автоматически и закреплён
  в списке. Общие константы для клиента и сервера.
*/

export const SAVED_TITLE = "Избранное";
export const SAVED_EMOJI = "🔖";
export const SAVED_GRADIENT = 2; // голубой градиент из палитры

export function savedChatId(userId: string): string {
  return `saved:${userId}`;
}
