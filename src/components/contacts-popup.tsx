"use client";

/*
  Контакты: список и добавление по номеру телефона или логину.
  Клик по контакту открывает с ним чат. Список живёт на сервере —
  тот же, что в приложении для iPhone.
*/

import { useEffect, useId, useState } from "react";
import { Avatar } from "@/components/avatar";
import { CloseIcon } from "@/components/icons";
import { PhoneField, phoneFromValue, phoneValueFrom, type PhoneValue } from "@/components/phone-field";
import { VerifiedBadge } from "@/components/verified";
import { formatPhone } from "@/lib/phone";
import { displayName, isSupportUsername } from "@/lib/support";

export type Contact = {
  username: string;
  fullName: string | null;
  phone: string | null;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  online: boolean;
};

type AddMode = "phone" | "username";

type Props = {
  onClose: () => void;
  // Открыть чат; вернёт текст ошибки, если не получилось.
  onWrite: (username: string) => Promise<string | null>;
};

export function ContactsPopup({ onClose, onWrite }: Props) {
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [mode, setMode] = useState<AddMode>("phone");
  const [phone, setPhone] = useState<PhoneValue>(() => phoneValueFrom(null));
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const response = await fetch("/api/contacts");
        if (!response.ok) throw new Error(String(response.status));
        const data = (await response.json()) as { contacts: Contact[] };
        if (alive) setContacts(data.contacts);
      } catch {
        if (alive) setLoadFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const phoneValue = phoneFromValue(phone);
  const target =
    mode === "phone"
      ? phoneValue
        ? { phone: phoneValue }
        : null
      : username.trim()
        ? { username: username.trim() }
        : null;

  async function handleAdd(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !target) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/contacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target),
      });
      const data = (await response.json()) as { error?: string; contact?: Contact };
      if (!response.ok || !data.contact) {
        setError(data.error ?? "Не получилось добавить");
        return;
      }
      const added = data.contact;
      setContacts((list) => [added, ...(list ?? []).filter((c) => c.username !== added.username)]);
      setPhone((v) => ({ ...v, local: "" }));
      setUsername("");
    } catch {
      setError("Нет связи с сервером");
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove(contact: Contact) {
    const previous = contacts;
    setContacts((list) => (list ?? []).filter((c) => c.username !== contact.username));
    try {
      const response = await fetch("/api/contacts", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: contact.username }),
      });
      if (!response.ok) throw new Error(String(response.status));
    } catch {
      setContacts(previous);
      setError("Не получилось удалить контакт");
    }
  }

  return (
    <div className="viewport-fixed z-50 flex items-center justify-center p-6">
      <button
        type="button"
        aria-label="Закрыть контакты"
        onClick={onClose}
        className="popup-backdrop absolute inset-0 cursor-default bg-ink/25 backdrop-blur-sm"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="contacts-title"
        className="popup-enter relative flex max-h-[min(40rem,calc(100dvh-3rem))] w-full max-w-[23rem] flex-col rounded-[24px] bg-card shadow-[0_24px_80px_rgba(16,20,24,0.28)] ring-1 ring-ink/8"
      >
        <div className="flex items-center justify-between px-6 pb-2 pt-5">
          <h2 id="contacts-title" className="font-display text-[1.15rem] font-semibold tracking-[-0.02em]">
            Контакты
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="press -mr-2 flex size-9 items-center justify-center rounded-full text-ink-muted hover:bg-ink/8 hover:text-ink"
          >
            <CloseIcon size={20} />
          </button>
        </div>

        <form onSubmit={handleAdd} noValidate className="border-b border-line/60 px-6 pb-4">
          <div role="radiogroup" aria-label="Как добавить" className="mb-2 flex gap-4 text-[0.85rem]">
            {(["phone", "username"] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={mode === value}
                onClick={() => {
                  setMode(value);
                  setError(null);
                }}
                className={`py-1 font-medium ${mode === value ? "text-ink" : "text-ink-muted hover:text-ink"}`}
              >
                {value === "phone" ? "По номеру" : "По логину"}
              </button>
            ))}
          </div>

          {mode === "phone" ? (
            <PhoneField
              value={phone}
              onChange={(v) => {
                setPhone(v);
                setError(null);
              }}
              disabled={busy}
              invalid={!!error}
              describedBy={error ? errorId : undefined}
            />
          ) : (
            <div className="relative">
              <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink-muted">@</span>
              <input
                type="text"
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value.toLowerCase().replace(/^@/, ""));
                  setError(null);
                }}
                disabled={busy}
                aria-label="Логин"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : undefined}
                placeholder="username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="field"
                style={{ paddingLeft: "2.4rem" }}
              />
            </div>
          )}

          <p id={errorId} role={error ? "alert" : undefined} className="mt-1.5 min-h-5 text-[0.8rem] text-danger">
            {error}
          </p>

          <button
            type="submit"
            disabled={busy || !target}
            className="press w-full rounded-control bg-btn px-6 py-2.5 text-[0.9rem] font-medium text-white hover:opacity-90 disabled:opacity-40"
          >
            {busy ? "Ищем…" : "Добавить в контакты"}
          </button>
        </form>

        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          {loadFailed ? (
            <p role="alert" className="px-3 py-6 text-center text-[0.9rem] text-danger">
              Не получилось загрузить контакты
            </p>
          ) : !contacts ? (
            <div className="flex justify-center py-8">
              <span className="spinner size-6 animate-spin rounded-full border-2 border-ink/15 border-t-ink" />
            </div>
          ) : contacts.length === 0 ? (
            <p className="px-3 py-6 text-center text-[0.85rem] leading-relaxed text-ink-muted">
              Пока пусто. Добавьте человека по номеру телефона или логину — он появится здесь.
            </p>
          ) : (
            <ul>
              {contacts.map((contact) => (
                <li key={contact.username} className="group flex items-center rounded-[14px] hover:bg-ink/3">
                  <button
                    type="button"
                    onClick={() =>
                      void onWrite(contact.username).then((failure) => failure && setError(failure))
                    }
                    className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left"
                  >
                    <Avatar
                      username={contact.username}
                      avatar={contact.avatar}
                      emoji={contact.emoji}
                      color={contact.color}
                      gradient={contact.gradient}
                      size={40}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1">
                        <span className="truncate font-medium">
                          {displayName(contact.username, contact.fullName)}
                        </span>
                        {isSupportUsername(contact.username) && <VerifiedBadge size={13} />}
                      </span>
                      <span className="block truncate text-[0.8rem] text-ink-muted tabular-nums">
                        {contact.phone ? formatPhone(contact.phone) : `@${contact.username}`}
                        {contact.online ? " · в сети" : ""}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRemove(contact)}
                    aria-label={`Удалить ${displayName(contact.username, contact.fullName)} из контактов`}
                    title="Удалить из контактов"
                    className="press mr-2 flex size-8 shrink-0 items-center justify-center rounded-full text-ink-muted opacity-60 hover:bg-ink/8 hover:text-danger hover:opacity-100 focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100"
                  >
                    <CloseIcon size={16} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
