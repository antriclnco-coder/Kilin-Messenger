"use client";

/*
  Подписка на web push со стороны клиента.

  Требования iOS: приложение с экрана «Домой» (standalone), iOS 16.4+,
  разрешение запрошено из жеста, service worker зарегистрирован. Все шаги
  собраны здесь, чтобы вызывающий код (тумблер в профиле, форма входа)
  оставался простым.
*/

export function isPushSupported(): boolean {
  if (typeof window === "undefined") return false;
  return (
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export function isStandalone(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(display-mode: standalone)")?.matches ||
    // Safari на iOS выставляет это поле только у приложения с «Домоя».
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (navigator as any).standalone === true
  );
}

async function urlBase64ToUint8Array(base64: string): Promise<Uint8Array> {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

// Подписка + отправка её на сервер. Зовите после того, как разрешение выдано.
export async function subscribeToPush(): Promise<boolean> {
  if (!isPushSupported()) return false;
  try {
    if (Notification.permission !== "granted") return false;

    const registration = await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;

    const keyResponse = await fetch("/api/push/key");
    if (!keyResponse.ok) return false;
    const { publicKey } = (await keyResponse.json()) as { publicKey: string };

    // applicationServerKey принимает BufferSource — конвертируем base64.
    const applicationServerKey = await urlBase64ToUint8Array(publicKey);
    const existing = await registration.pushManager.getSubscription();
    const subscription =
      existing ??
      (await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey as unknown as BufferSource,
      }));

    const subscribeResponse = await fetch("/api/push/subscribe", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(subscription.toJSON()),
    });
    return subscribeResponse.ok;
  } catch {
    return false;
  }
}

export async function unsubscribeFromPush(): Promise<void> {
  if (!isPushSupported()) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = await registration?.pushManager.getSubscription();
    if (!subscription) return;
    await fetch("/api/push/subscribe", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    });
    await subscription.unsubscribe();
  } catch {
    // Не подписаны или SW недоступен — считать выключенным.
  }
}
