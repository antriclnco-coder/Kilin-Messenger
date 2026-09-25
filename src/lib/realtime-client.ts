"use client";

import { useEffect, useState } from "react";

/*
  Подписка на /api/events: сервер присылает «change», когда в базе что-то
  поменялось, и клиент перечитывает нужное. Пока поток жив, частый опрос
  не нужен — возвращаем true, и экран опрашивает сервер редко, на всякий случай.
  EventSource сам переподключается после обрыва; закрытый насовсем (например,
  401 или сервер без /api/events) пробуем открыть заново с растущей паузой.

  tick растёт на каждый сигнал (и на подключение — пока нас не было, могли
  что-то пропустить): экран перечитывает данные в эффекте по tick.
*/

export function useRealtime(): { connected: boolean; tick: number } {
  const [connected, setConnected] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    let source: EventSource | null = null;
    let attempt = 0;
    let timer: number | undefined;
    let stopped = false;

    const connect = () => {
      if (stopped) return;
      source = new EventSource("/api/events");
      source.addEventListener("ready", () => {
        attempt = 0;
        setConnected(true);
        setTick((t) => t + 1);
      });
      source.addEventListener("change", () => setTick((t) => t + 1));
      source.onerror = () => {
        setConnected(false);
        if (source?.readyState === EventSource.CLOSED) {
          source.close();
          const delay = Math.min(30_000, 2000 * 2 ** attempt);
          attempt += 1;
          timer = window.setTimeout(connect, delay);
        }
      };
    };

    connect();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      source?.close();
    };
  }, []);

  return { connected, tick };
}
