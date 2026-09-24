"use client";

/*
  Подсказка «Добавить на экран „Домой“» для iPhone/iPad.

  iOS не даёт программного промпта установки (нет beforeinstallprompt),
  единственный путь — показать пользователю шаги: Поделиться →
  «На экран „Домой“». Показываем один раз: iOS Safari, не установлен
  (не standalone), в localStorage нет отметки.
*/

import { useEffect, useState } from "react";

const STORAGE_KEY = "kilin:add-to-home";

// iOS-устройство: iPhone/iPad/iPod по UA плюс iPad в «режиме сайта»,
// который прикидывается Macintosh (iPadOS 13+) — узнаём по тачу.
function isAppleDevice(): boolean {
  const ua = navigator.userAgent;
  const iOSByUA = /iphone|ipad|ipod/i.test(ua);
  // iPad в «режиме сайта» прикидывается Macintosh (iPadOS 13+) — узнаём по тачу.
  const iPadAsMac = /macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
  return iOSByUA || iPadAsMac;
}

function isSafari(): boolean {
  const ua = navigator.userAgent;
  const isSafariUA = /safari/i.test(ua);
  // Chrome, Firefox, Edge на iOS тоже WebKit и тоже умеют «На экран „Домой“»,
  // но инструкция с иконкой Поделиться честнее всего выглядит в Safari.
  const isOtherBrowser = /crios|fxios|edgiOS|opt/i.test(ua);
  return isSafariUA && !isOtherBrowser;
}

function isStandalone(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    // Свойство только у Safari на iOS.
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function AddToHomePrompt() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      if (localStorage.getItem(STORAGE_KEY)) return;
    } catch {
      // Приватный режим без localStorage — просто покажем.
    }
    if (!isAppleDevice() || !isSafari() || isStandalone()) return;

    // Небольшая пауза: сначала пусть загрузится сам сайт.
    const timer = setTimeout(() => setVisible(true), 1500);
    return () => clearTimeout(timer);
  }, []);

  // Если добавили на экран и перезапустили как приложение — баннер не нужен,
  // но и в живую сессию закрываем при переходе в standalone.
  useEffect(() => {
    if (!visible) return;
    const media = window.matchMedia("(display-mode: standalone)");
    const onStandalone = () => {
      if (media.matches) dismiss();
    };
    media.addEventListener("change", onStandalone);
    return () => media.removeEventListener("change", onStandalone);
  }, [visible]);

  function dismiss() {
    setVisible(false);
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {
      // Нет localStorage — покажем и в следующий раз, не страшно.
    }
  }

  if (!visible) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center px-4 pb-8 sm:items-center sm:pb-0">
      <button
        type="button"
        aria-label="Закрыть подсказку"
        onClick={dismiss}
        className="popup-backdrop absolute inset-0 cursor-default bg-ink/30 backdrop-blur-sm"
      />
      <div
        role="dialog"
        aria-label="Добавить Kilin на экран «Домой»"
        className="popup-enter relative w-full max-w-[22rem] rounded-[24px] bg-card/90 p-5 shadow-[0_24px_80px_rgba(16,20,24,0.3)] ring-1 ring-ink/10 backdrop-blur-2xl"
      >
        <div className="flex items-start gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon-192.png" alt="Kilin" className="size-12 rounded-[12px]" />
          <div className="min-w-0 flex-1">
            <h2 className="text-[1.05rem] font-semibold leading-snug">
              Добавить Kilin на экран «Домой»
            </h2>
            <p className="mt-0.5 text-[0.85rem] text-ink-muted">
              Мессенджер откроется как настоящее приложение — без адресной строки.
            </p>
          </div>
          <button
            type="button"
            aria-label="Закрыть"
            onClick={dismiss}
            className="press -mr-1 -mt-1 flex size-7 shrink-0 items-center justify-center rounded-full bg-ink/8 text-ink-muted hover:text-ink"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <ol className="mt-4 space-y-2.5">
          <li className="flex items-center gap-3">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-blue text-[0.8rem] font-semibold text-white">
              1
            </span>
            <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[0.9rem] leading-snug">
              Нажми
              {/* Иконка «Поделиться» из тулбара Safari */}
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-ink" aria-label="Поделиться">
                <path d="M12 3v12" />
                <path d="M8 6.5L12 3l4 3.5" />
                <path d="M6 10H5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-1" />
              </svg>
              <span className="font-medium">«Поделиться»</span> внизу в Safari
            </span>
          </li>
          <li className="flex items-center gap-3">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-blue text-[0.8rem] font-semibold text-white">
              2
            </span>
            <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[0.9rem] leading-snug">
              Выбери
              {/* Иконка пункта «На экран „Домой“» — квадрат с плюсом */}
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-ink" aria-label="На экран Домой">
                <rect x="4" y="4" width="16" height="16" rx="4" />
                <path d="M12 8.5v7M8.5 12h7" />
              </svg>
              <span className="font-medium">«На экран „Домой“»</span>
            </span>
          </li>
        </ol>

        <button
          type="button"
          onClick={dismiss}
          className="press mt-5 w-full rounded-control bg-btn px-6 py-2.5 text-[0.9rem] font-medium text-white hover:opacity-90"
        >
          Понятно
        </button>
      </div>
    </div>
  );
}
