"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { EyeIcon, EyeOffIcon } from "@/components/icons";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;

type Mode = "signin" | "signup";

const SUBMIT_LABELS: Record<Mode, string> = {
  signin: "Войти",
  signup: "Создать аккаунт",
};

export function AuthForm() {
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [jokeShown, setJokeShown] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const router = useRouter();

  // Ошибка показывается инлайн под формой, курсор ставим в поле,
  // которое виновато — чтобы исправлять было быстрее.
  function fail(message: string, field: "email" | "password") {
    setError(message);
    (field === "email" ? emailRef : passwordRef).current?.focus();
  }

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
    setJokeShown(false);
    setPassword("");
    // autoFocus only fires on mount, so the caret has to be moved by hand when
    // the mode changes under a keyboard user.
    requestAnimationFrame(() => emailRef.current?.focus());
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    // Первый жест пользователя на сайте — тап по кнопке входа. iOS Safari
    // даёт промпт уведомлений только из жеста, так что просим прямо здесь:
    // к моменту попадания в чат разрешение уже запрошено.
    try {
      if ("Notification" in window && Notification.permission === "default") {
        void Notification.requestPermission();
      }
    } catch {
      // Нет API уведомлений (старый браузер) — не мешаем входу.
    }

    const trimmed = email.trim();

    if (!EMAIL_PATTERN.test(trimmed)) {
      fail("Введите адрес почты — например, you@example.com.", "email");
      return;
    }
    if (password.length < MIN_PASSWORD) {
      fail(`Пароль должен быть не короче ${MIN_PASSWORD} символов.`, "password");
      return;
    }

    setError(null);
    setBusy(true);

    try {
      const response = await fetch(`/api/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimmed, password }),
      });
      const data = (await response.json()) as { error?: string; needsUsername?: boolean };

      if (!response.ok) {
        setBusy(false);
        // На входе чаще всего ошибаются паролем, при регистрации — почтой.
        fail(data.error ?? "Что-то пошло не так, попробуйте ещё раз", mode === "signin" ? "password" : "email");
        return;
      }

      router.push(data.needsUsername ? "/onboarding" : "/chat");
    } catch {
      setBusy(false);
      fail("Нет связи с сервером — проверьте подключение", "email");
    }
  }

  return (
    <div>
      <div className="flex gap-3 mb-6">
        {(["signin", "signup"] as const).map((value) => {
          const active = mode === value;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={active}
              onClick={() => switchMode(value)}
              disabled={busy}
              className={`text-[0.95rem] font-medium disabled:opacity-60 ${
                active ? "text-ink" : "text-ink-muted hover:text-ink"
              }`}
            >
              {value === "signin" ? "Вход" : "Регистрация"}
            </button>
          );
        })}
      </div>

      <form onSubmit={handleSubmit} noValidate className="space-y-3">
        <input
          id="email"
          ref={emailRef}
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoFocus
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            if (error) setError(null);
          }}
          disabled={busy}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          placeholder="Email"
          className="field"
        />

        <div className="relative">
        <input
          id="password"
          ref={passwordRef}
          name="password"
          type={showPassword ? "text" : "password"}
          autoComplete={mode === "signup" ? "new-password" : "current-password"}
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            if (error) setError(null);
          }}
          disabled={busy}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          placeholder="Пароль"
          className="field"
          style={{ paddingRight: "3.25rem" }}
        />
        {/* Показать пароль: на телефоне опечатку в скрытом поле не видно */}
        <button
          type="button"
          onClick={() => setShowPassword((v) => !v)}
          aria-label={showPassword ? "Скрыть пароль" : "Показать пароль"}
          aria-pressed={showPassword}
          aria-controls="password"
          className="press absolute right-2 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-full text-ink-muted hover:bg-ink/8 hover:text-ink"
        >
          {showPassword ? <EyeOffIcon size={20} /> : <EyeIcon size={20} />}
        </button>
        </div>

        <div className="h-5">
          {error && (
            <p id={errorId} role="alert" className="text-[0.85rem] text-danger">
              {error}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={busy}
          aria-busy={busy}
          className={`press flex w-full items-center justify-center gap-2 rounded-control bg-btn px-6 py-3 text-[0.95rem] font-medium text-white ${
            busy ? "cursor-wait opacity-80" : "hover:opacity-90"
          }`}
        >
          {busy && (
            <span
              aria-hidden
              className="spinner size-4 animate-spin rounded-full border-2 border-white/35 border-t-white"
            />
          )}
          {SUBMIT_LABELS[mode]}
        </button>

        <div className="h-6 flex items-center justify-center">
          {mode === "signin" && !jokeShown && (
            <button
              type="button"
              onClick={() => setJokeShown(true)}
              className="text-[0.85rem] text-ink-muted hover:text-ink"
            >
              Забыли пароль?
            </button>
          )}
          {jokeShown && (
            <p className="text-[0.85rem] text-ink-muted">
              Ну ты и попросил 🤡
            </p>
          )}
        </div>
      </form>
    </div>
  );
}
