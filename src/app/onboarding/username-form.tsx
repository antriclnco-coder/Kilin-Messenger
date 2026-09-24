"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CheckIcon } from "@/components/icons";

const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

type Availability = "idle" | "checking" | "available" | "taken" | "invalid";

export function UsernameForm({ onDone }: { onDone: (username: string) => void }) {
  const [username, setUsername] = useState("");
  const [remoteStatus, setRemoteStatus] = useState<"idle" | "available" | "taken">("idle");
  const [checkedValue, setCheckedValue] = useState("");
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const hintId = useId();

  const normalized = username.trim().toLowerCase();

  // Проверка имени на сервере — с задержкой, чтобы не дёргать API на каждый символ.
  useEffect(() => {
    if (!USERNAME_PATTERN.test(normalized)) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(
          `/api/auth/username/available?u=${encodeURIComponent(normalized)}`,
          { signal: controller.signal },
        );
        const data = (await response.json()) as { available: boolean };
        setRemoteStatus(data.available ? "available" : "taken");
        setCheckedValue(normalized);
      } catch {
        if (!controller.signal.aborted) {
          setRemoteStatus("idle");
          setCheckedValue(normalized);
        }
      }
    }, 350);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [normalized]);

  // Статус выводится из введённого значения и последнего ответа сервера,
  // а не хранится отдельно — эффект только приносит ответ.
  const availability: Availability = !normalized
    ? "idle"
    : !USERNAME_PATTERN.test(normalized)
      ? "invalid"
      : checkedValue !== normalized || remoteStatus === "idle"
        ? "checking"
        : remoteStatus;

  const canSubmit = USERNAME_PATTERN.test(normalized);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canSubmit) return;

    setServerError(null);
    setBusy(true);
    try {
      const response = await fetch("/api/auth/username", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: normalized }),
      });
      const data = (await response.json()) as { error?: string };

      if (!response.ok) {
        setServerError(data.error ?? "Не получилось сохранить имя");
        setBusy(false);
        inputRef.current?.focus();
        return;
      }
      onDone(normalized);
    } catch {
      setServerError("Нет связи с сервером — проверьте подключение");
      setBusy(false);
    }
  }

  const hints: Record<Availability, string | null> = {
    idle: null,
    invalid: "3–20 символов: латиница, цифры и _",
    checking: "Проверяем…",
    available: "Имя свободно",
    taken: "Это имя уже занято",
  };
  const hint = serverError ?? hints[availability];
  const hintTone =
    serverError || availability === "taken" || availability === "invalid"
      ? "text-danger"
      : availability === "available"
        ? "text-ink"
        : "text-ink-muted";

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-3">
      <div className="relative">
        <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink-muted">@</span>
        <input
          id="username"
          ref={inputRef}
          name="username"
          type="text"
          autoComplete="username"
          autoFocus
          spellCheck={false}
          value={username}
          onChange={(event) => {
            setUsername(event.target.value.toLowerCase());
            setServerError(null);
          }}
          disabled={busy}
          aria-invalid={
            availability === "taken" || availability === "invalid" ? true : undefined
          }
          aria-describedby={hint ? hintId : undefined}
          placeholder="username"
          className="field"
          style={{ paddingLeft: "2.4rem" }}
        />
      </div>

      <div className="h-5">
        {hint && (
          <p
            id={hintId}
            role={serverError ? "alert" : undefined}
            className={`flex items-center gap-1 text-[0.85rem] ${hintTone}`}
          >
            {!serverError && availability === "available" && (
              <CheckIcon size={16} strokeWidth={2.2} className="text-blue" />
            )}
            {hint}
          </p>
        )}
      </div>

      <button
        type="submit"
        disabled={busy || !canSubmit}
        className={`press w-full rounded-control bg-btn px-6 py-3 text-[0.95rem] font-medium text-white ${
          busy ? "cursor-wait opacity-80" : "hover:opacity-90"
        } disabled:opacity-40`}
      >
        {busy ? "..." : "Продолжить"}
      </button>
    </form>
  );
}
