"use client";

/*
  Попап настроек: выбор темы оформления. Значение хранится в localStorage
  («kilin:theme»: system | light | dark) и применяется к <html> как
  data-theme — его читают CSS-переменные из globals.css. Инлайн-скрипт в
  layout делает то же самое до первой отрисовки, поэтому выбора здесь
  достаточно, чтобы тема менялась мгновенно.
*/

import { useEffect, useState } from "react";
import { AutoThemeIcon, MoonIcon, SunIcon } from "@/components/icons";

type ThemeChoice = "system" | "light" | "dark";

const STORAGE_KEY = "kilin:theme";

const THEME_LABELS: { value: ThemeChoice; label: string; hint: string; Icon: typeof SunIcon }[] = [
  { value: "system", label: "Системная", hint: "как в устройстве", Icon: AutoThemeIcon },
  { value: "light", label: "Светлая", hint: "всегда светлая", Icon: SunIcon },
  { value: "dark", label: "Тёмная", hint: "всегда тёмная", Icon: MoonIcon },
];

function applyTheme(choice: ThemeChoice) {
  const dark =
    choice === "dark" ||
    (choice === "system" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);
  if (dark) {
    document.documentElement.dataset.theme = "dark";
  } else {
    delete document.documentElement.dataset.theme;
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", dark ? "#0e1114" : "#fafafa");
}

function currentChoice(): ThemeChoice {
  const stored = localStorage.getItem(STORAGE_KEY);
  return stored === "light" || stored === "dark" ? stored : "system";
}

export function SettingsPopup({ onClose }: { onClose: () => void }) {
  // Ленивая инициализация: читаем выбор сразу, без эффекта.
  const [choice, setChoice] = useState<ThemeChoice>(() =>
    typeof window === "undefined" ? "system" : currentChoice(),
  );

  useEffect(() => {
    // Системная тема может смениться, пока открыт попап — следим.
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => {
      if (currentChoice() === "system") applyTheme("system");
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function select(next: ThemeChoice) {
    setChoice(next);
    localStorage.setItem(STORAGE_KEY, next);
    applyTheme(next);
  }

  return (
    <div className="viewport-fixed z-50 flex items-center justify-center p-6">
      <button
        type="button"
        aria-label="Закрыть настройки"
        onClick={onClose}
        className="popup-backdrop absolute inset-0 cursor-default bg-ink/25 backdrop-blur-sm"
      />
      <div className="popup-enter relative w-full max-w-[21rem] rounded-[24px] bg-card p-6 shadow-[0_24px_80px_rgba(16,20,24,0.28)] ring-1 ring-ink/8">
        <h2 className="font-display text-[1.15rem] font-semibold tracking-[-0.02em]">
          Настройки
        </h2>

        <h3 className="mt-5 mb-2 text-[0.7rem] font-medium uppercase tracking-wide text-ink-muted">
          Тема оформления
        </h3>
        <div className="grid grid-cols-3 gap-1.5">
          {THEME_LABELS.map((option) => (
            <button
              key={option.value}
              aria-pressed={choice === option.value}
              onClick={() => select(option.value)}
              className={`press flex flex-col items-center justify-start rounded-[12px] px-2 py-2.5 text-center transition-colors ${
                choice === option.value
                  ? "bg-btn text-white"
                  : "bg-ink/5 text-ink hover:bg-ink/8"
              }`}
            >
              <option.Icon size={22} className="mb-1.5" />
              <span className="block text-[0.85rem] font-medium">{option.label}</span>
              <span
                className={`mt-0.5 block text-[0.65rem] ${
                  choice === option.value ? "text-white/70" : "text-ink-muted"
                }`}
              >
                {option.hint}
              </span>
            </button>
          ))}
        </div>

        <button
          onClick={onClose}
          className="press mt-6 w-full rounded-control bg-btn px-6 py-3 text-[0.95rem] font-medium text-white hover:opacity-90"
        >
          Готово
        </button>
      </div>
    </div>
  );
}
