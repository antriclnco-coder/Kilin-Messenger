"use client";

/*
  Выбор времени отложенной отправки: быстрые варианты и своё время.
  Время показываем и выбираем в часовом поясе устройства, на сервер
  уходит метка в миллисекундах.
*/

import { useEffect, useMemo, useState } from "react";
import { ClockIcon } from "@/components/icons";

function atHour(base: Date, dayOffset: number, hour: number): Date {
  const date = new Date(base);
  date.setDate(date.getDate() + dayOffset);
  date.setHours(hour, 0, 0, 0);
  return date;
}

// Для <input type="datetime-local">: локальное время без часового пояса.
function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatSendAt(ts: number): string {
  const date = new Date(ts);
  const today = new Date();
  const tomorrow = new Date();
  tomorrow.setDate(today.getDate() + 1);
  const time = date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  if (date.toDateString() === today.toDateString()) return `сегодня в ${time}`;
  if (date.toDateString() === tomorrow.toDateString()) return `завтра в ${time}`;
  return `${date.toLocaleDateString("ru-RU", { day: "numeric", month: "long" })} в ${time}`;
}

export function SchedulePicker({
  onPick,
  onClose,
}: {
  onPick: (sendAt: number) => void;
  onClose: () => void;
}) {
  const [now] = useState(() => new Date());
  const [custom, setCustom] = useState(() => toLocalInput(new Date(now.getTime() + 60 * 60 * 1000)));
  const [error, setError] = useState<string | null>(null);

  const presets = useMemo(() => {
    const list: { label: string; date: Date }[] = [];
    list.push({ label: "Через час", date: new Date(now.getTime() + 60 * 60 * 1000) });
    const evening = atHour(now, 0, 19);
    if (evening.getTime() - now.getTime() > 30 * 60 * 1000) list.push({ label: "Сегодня вечером", date: evening });
    list.push({ label: "Завтра утром", date: atHour(now, 1, 9) });
    // Понедельник 9:00 — ближайший, не сегодня.
    const days = (8 - now.getDay()) % 7 || 7;
    list.push({ label: "В понедельник утром", date: atHour(now, days, 9) });
    return list;
  }, [now]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function pickCustom() {
    const date = new Date(custom);
    if (Number.isNaN(date.getTime()) || date.getTime() - Date.now() < 60_000) {
      setError("Выберите время хотя бы на минуту позже");
      return;
    }
    onPick(date.getTime());
  }

  return (
    <div className="viewport-fixed z-50 flex items-center justify-center p-6">
      <button
        type="button"
        aria-label="Не откладывать"
        onClick={onClose}
        className="popup-backdrop absolute inset-0 cursor-default bg-ink/25 backdrop-blur-sm"
      />
      <div
        role="dialog"
        aria-label="Отправить позже"
        className="popup-enter relative w-full max-w-[21rem] rounded-[24px] bg-card p-5 shadow-[0_24px_80px_rgba(16,20,24,0.28)] ring-1 ring-ink/8"
      >
        <h2 className="flex items-center gap-2 font-display text-[1.05rem] font-semibold tracking-[-0.02em]">
          <ClockIcon size={20} className="text-blue-deep" />
          Отправить позже
        </h2>
        <p className="mt-1 text-[0.8rem] text-ink-muted">
          Сообщение уйдёт само в выбранное время, даже если вы не в сети.
        </p>
        <div className="mt-3 space-y-1">
          {presets.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => onPick(preset.date.getTime())}
              className="press flex w-full items-baseline justify-between gap-3 rounded-[12px] px-3 py-2 text-left hover:bg-ink/5"
            >
              <span className="text-[0.9rem]">{preset.label}</span>
              <span className="shrink-0 whitespace-nowrap text-[0.75rem] text-ink-muted">{formatSendAt(preset.date.getTime())}</span>
            </button>
          ))}
        </div>
        <div className="mt-3 border-t border-ink/8 pt-3">
          <label className="block px-1 text-[0.8rem] text-ink-muted" htmlFor="schedule-custom">
            Своё время
          </label>
          <div className="mt-1 flex gap-2">
            <input
              id="schedule-custom"
              type="datetime-local"
              value={custom}
              min={toLocalInput(now)}
              onChange={(e) => {
                setCustom(e.target.value);
                setError(null);
              }}
              className="min-w-0 flex-1 rounded-[10px] bg-ink/5 px-3 py-2 text-base outline-none focus:bg-ink/8"
            />
            <button
              type="button"
              onClick={pickCustom}
              className="press shrink-0 rounded-[10px] bg-btn px-3 py-2 text-[0.85rem] font-medium text-white"
            >
              Готово
            </button>
          </div>
          <p className="mt-1 h-4 px-1 text-[0.75rem] text-danger" role="alert">
            {error}
          </p>
        </div>
      </div>
    </div>
  );
}
