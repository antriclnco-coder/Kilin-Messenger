/*
  Service worker Kilin: принимает web push и показывает системное
  уведомление. Регистрируется только в standalone-режиме (iOS отдаёт push
  исключительно приложению с экрана «Домой»), поэтому безопасен и для
  обычной вкладки Safari — там подписка просто не заведётся.
*/

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  let payload = { title: "Kilin", body: "Новое сообщение", chatId: null };
  try {
    if (event.data) {
      payload = { ...payload, ...event.data.json() };
    }
  } catch {
    // Тело не распарсилось — показываем дефолтный текст.
  }

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: payload.tag || "kilin-message",
      renotify: true,
      requireInteraction: payload.kind === "call",
      vibrate: payload.kind === "call" ? [300, 200, 300, 200, 300] : undefined,
      data: { chatId: payload.chatId },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const chatId = event.notification.data?.chatId;
  const url = chatId ? `/chat?chat=${encodeURIComponent(chatId)}` : "/chat";

  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of clientList) {
        if (new URL(client.url).pathname.startsWith("/chat")) {
          await client.focus();
          if (chatId) client.postMessage({ type: "open-chat", chatId });
          return;
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});
