"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CheckIcon } from "@/components/icons";
import { PhoneField, phoneFromValue, phoneValueFrom, type PhoneValue } from "@/components/phone-field";
import { cleanName, MAX_NAME_LENGTH } from "@/lib/phone";

const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

type Availability = "idle" | "checking" | "available" | "taken" | "invalid";

export type Identity = {
  username: string;
  firstName: string;
  lastName: string;
  phone: string | null;
};

// Шаг «Как вас зовут»: имя и логин обязательны, фамилия и номер — нет.
export function IdentityForm({
  initial,
  onDone,
}: {
  initial: Identity;
  onDone: (identity: Identity) => void;
}) {
  const [firstName, setFirstName] = useState(initial.firstName);
  const [lastName, setLastName] = useState(initial.lastName);
  const [username, setUsername] = useState(initial.username);
  const [phone, setPhone] = useState<PhoneValue>(() => phoneValueFrom(initial.phone));
  const [remoteStatus, setRemoteStatus] = useState<"idle" | "available" | "taken">("idle");
  const [checkedValue, setCheckedValue] = useState("");
  const [serverError, setServerError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const firstRef = useRef<HTMLInputElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const usernameHintId = useId();
  const phoneHintId = useId();
  const errorId = useId();

  const normalized = username.trim().toLowerCase();

  // Проверка логина на сервере — с задержкой, чтобы не дёргать API на каждый символ.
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

  const phoneValue = phoneFromValue(phone);
  const phoneIncomplete = phoneValue === undefined;
  const canSubmit =
    cleanName(firstName).length > 0 && USERNAME_PATTERN.test(normalized) && availability !== "taken" && !phoneIncomplete;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (!cleanName(firstName)) {
      firstRef.current?.focus();
      return;
    }
    if (!canSubmit) return;

    setServerError(null);
    setBusy(true);
    const identity: Identity = {
      username: normalized,
      firstName: cleanName(firstName),
      lastName: cleanName(lastName),
      phone: phoneValue ?? null,
    };
    try {
      const response = await fetch("/api/auth/username", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(identity),
      });
      const data = (await response.json()) as { error?: string };

      if (!response.ok) {
        setServerError(data.error ?? "Не получилось сохранить");
        setBusy(false);
        return;
      }
      onDone(identity);
    } catch {
      setServerError("Нет связи с сервером — проверьте подключение");
      setBusy(false);
    }
  }

  const hints: Record<Availability, string | null> = {
    idle: "Латиница, цифры и _, от 3 до 20 символов",
    invalid: "3–20 символов: латиница, цифры и _",
    checking: "Проверяем…",
    available: "Свободно",
    taken: "Этот логин уже занят",
  };
  const usernameHint = hints[availability];
  const usernameTone =
    availability === "taken" || availability === "invalid"
      ? "text-danger"
      : availability === "available"
        ? "text-ink"
        : "text-ink-muted";
  const missingDigits = phone.country.digits - phone.local.length;

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-5">
      <fieldset className="space-y-2" disabled={busy}>
        <legend className="sr-only">Имя</legend>
        <input
          id="first-name"
          ref={firstRef}
          name="given-name"
          type="text"
          autoComplete="given-name"
          autoCapitalize="words"
          autoFocus
          maxLength={MAX_NAME_LENGTH}
          value={firstName}
          onChange={(e) => {
            setFirstName(e.target.value);
            setServerError(null);
          }}
          aria-label="Имя"
          aria-required
          placeholder="Имя"
          className="field"
        />
        <input
          id="last-name"
          name="family-name"
          type="text"
          autoComplete="family-name"
          autoCapitalize="words"
          maxLength={MAX_NAME_LENGTH}
          value={lastName}
          onChange={(e) => {
            setLastName(e.target.value);
            setServerError(null);
          }}
          aria-label="Фамилия, по желанию"
          placeholder="Фамилия (по желанию)"
          className="field"
        />
      </fieldset>

      <div>
        <label htmlFor="username" className="mb-1.5 block text-[0.8rem] font-medium text-ink-muted">
          Логин — по нему вас найдут
        </label>
        <div className="relative">
          <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink-muted">@</span>
          <input
            id="username"
            ref={usernameRef}
            name="username"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            value={username}
            onChange={(event) => {
              setUsername(event.target.value.toLowerCase().replace(/^@/, ""));
              setServerError(null);
            }}
            disabled={busy}
            aria-invalid={availability === "taken" || availability === "invalid" ? true : undefined}
            aria-describedby={usernameHintId}
            placeholder="username"
            className="field"
            style={{ paddingLeft: "2.4rem" }}
          />
        </div>
        <p
          id={usernameHintId}
          aria-live="polite"
          className={`mt-1.5 flex min-h-5 items-center gap-1 text-[0.8rem] ${usernameTone}`}
        >
          {availability === "available" && <CheckIcon size={15} strokeWidth={2.2} className="text-blue" />}
          {usernameHint}
        </p>
      </div>

      <div>
        <label htmlFor="phone" className="mb-1.5 block text-[0.8rem] font-medium text-ink-muted">
          Телефон — по желанию
        </label>
        <PhoneField
          id="phone"
          value={phone}
          onChange={(v) => {
            setPhone(v);
            setServerError(null);
          }}
          disabled={busy}
          describedBy={phoneHintId}
        />
        <p id={phoneHintId} aria-live="polite" className="mt-1.5 min-h-5 text-[0.8rem] text-ink-muted">
          {phoneIncomplete
            ? `Осталось цифр: ${missingDigits}`
            : "Номер увидят только те, кого вы добавите в контакты"}
        </p>
      </div>

      <div className="min-h-5">
        {serverError && (
          <p id={errorId} role="alert" className="text-[0.85rem] text-danger">
            {serverError}
          </p>
        )}
      </div>

      <button
        type="submit"
        disabled={busy || !canSubmit}
        aria-busy={busy}
        className={`press w-full rounded-control bg-btn px-6 py-3 text-[0.95rem] font-medium text-white ${
          busy ? "cursor-wait opacity-80" : "hover:opacity-90"
        } disabled:opacity-40`}
      >
        {busy ? "Сохраняем…" : "Продолжить"}
      </button>
    </form>
  );
}
