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

// «Поделиться → Kilin» (share_target в манифесте): форму с текстом и
// файлом кладём в кэш и открываем чат — там выбирают, кому отправить.
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "POST" || url.pathname !== "/share-target") return;
  event.respondWith(
    (async () => {
      const form = await event.request.formData();
      const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      const cache = await caches.open("kilin-share");
      const meta = {
        title: String(form.get("title") || ""),
        text: String(form.get("text") || ""),
        url: String(form.get("url") || ""),
        files: [],
      };
      const files = form.getAll("media").filter((f) => typeof f === "object" && f !== null);
      for (const [index, file] of files.slice(0, 1).entries()) {
        const key = `/share-data/${id}/${index}`;
        await cache.put(key, new Response(file, { headers: { "Content-Type": file.type || "application/octet-stream" } }));
        meta.files.push({ key, name: file.name || "файл", type: file.type || "" });
      }
      await cache.put(
        `/share-data/${id}/meta`,
        new Response(JSON.stringify(meta), { headers: { "Content-Type": "application/json" } }),
      );
      return Response.redirect(`/chat?share=${id}`, 303);
    })(),
  );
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
