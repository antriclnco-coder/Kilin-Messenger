/*
  Очередь неотправленных сообщений веб-версии. Сообщение попадает сюда до
  отправки и уходит из очереди, только когда сервер его принял. Нет сети
  или вкладку закрыли — после перезагрузки или появления связи оно уйдёт
  само. clientId не даёт серверу создать дубль, если ответ потерялся.
*/

export type OutboxAttachment = { kind: "image" | "video" | "audio"; dataUrl: string; name: string };

export type OutboxItem = {
  localId: string;
  clientId: string;
  chatId: string;
  text: string;
  replyId: string | null;
  reply: { id: string; sender: string; text: string; attachment: OutboxAttachment["kind"] | null } | null;
  attachment: OutboxAttachment | null;
  // Общий у фото/видео одного альбома (см. albumId на сервере).
  albumId?: string | null;
  createdAt: number;
};

const keyFor = (username: string) => `kilin:outbox:${username}`;

export function readOutbox(username: string): OutboxItem[] {
  try {
    const raw = localStorage.getItem(keyFor(username));
    const parsed = raw ? (JSON.parse(raw) as OutboxItem[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function writeOutbox(username: string, items: OutboxItem[]): void {
  try {
    localStorage.setItem(keyFor(username), JSON.stringify(items));
  } catch {
    // Не влезло (фото и видео большие): сохраняем хотя бы тексты,
    // вложения доживут в памяти до отправки.
    try {
      localStorage.setItem(keyFor(username), JSON.stringify(items.filter((i) => !i.attachment)));
    } catch {
      // Хранилище недоступно совсем — очередь живёт только в памяти.
    }
  }
}

export function clearOutbox(username: string): void {
  try {
    localStorage.removeItem(keyFor(username));
  } catch {
    // Нечего чистить.
  }
}

export function newClientId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
