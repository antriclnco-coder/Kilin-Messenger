"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Avatar } from "@/components/avatar";
import { AvatarEditor } from "@/components/avatar-editor";
import { ArrowLeftIcon, CheckIcon, UserPlusIcon } from "@/components/icons";
import { PhoneField, phoneFromValue, phoneValueFrom, type PhoneValue } from "@/components/phone-field";
import { VerifiedBadge } from "@/components/verified";
import { displayName, isSupportUsername } from "@/lib/support";
import { subscribeToPush, unsubscribeFromPush, isPushSupported } from "@/lib/push-client";
import type { AvatarValue } from "@/lib/palette";
import { cleanName, formatPhone, MAX_NAME_LENGTH } from "@/lib/phone";

export type ProfileData = {
  username: string;
  firstName: string;
  lastName: string;
  fullName: string | null;
  phone: string | null; // виден, только если владелец добавил вас в контакты
  isContact: boolean;
  bio: string;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  memberSince: number;
  online: boolean;
  lastSeenAt: number | null;
};

function formatLastSeen(ts: number | null): string {
  if (!ts) return "не в сети";
  const date = new Date(ts);
  const time = date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return `был(а) в сети в ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) {
    return `был(а) в сети вчера в ${time}`;
  }
  return `был(а) в сети ${date.toLocaleDateString("ru-RU", { day: "numeric", month: "short" })}`;
}

export function ProfileView({ profile, own }: { profile: ProfileData; own: boolean }) {
  const [editing, setEditing] = useState(false);
  const [bio, setBio] = useState(profile.bio);
  const [firstName, setFirstName] = useState(profile.firstName);
  const [lastName, setLastName] = useState(profile.lastName);
  const [phone, setPhone] = useState<PhoneValue>(() => phoneValueFrom(profile.phone));
  const [isContact, setIsContact] = useState(profile.isContact);
  const [contactBusy, setContactBusy] = useState(false);
  const [value, setValue] = useState<AvatarValue>({
    avatar: profile.avatar,
    emoji: profile.emoji,
    color: profile.color,
    gradient: profile.gradient,
  });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dmBusy, setDmBusy] = useState(false);
  // Тумблер системных уведомлений: состояние берём из Notification.permission.
  // Отозвать разрешение из браузера нельзя — выключение даёт подсказку.
  const [notifPermission, setNotifPermission] = useState<"default" | "granted" | "denied" | "na">(
    // На сервере window нет — там считаем уведомления недоступными.
    () => (typeof window !== "undefined" && "Notification" in window ? Notification.permission : "na"),
  );
  async function enableNotifications() {
    if (!isPushSupported()) return;
    try {
      const result = await Notification.requestPermission();
      if (result === "granted") await subscribeToPush();
      setNotifPermission(result);
    } catch {
      setNotifPermission(Notification.permission);
    }
  }

  async function disableNotifications() {
    await unsubscribeFromPush();
  }
  const router = useRouter();
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  // На мобильном свайп вправо возвращает к чатам — жест как у сворачивания чата.
  function handleTouchStart(e: React.TouchEvent) {
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  }

  function handleTouchEnd(e: React.TouchEvent) {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (dx > 70 && Math.abs(dx) > Math.abs(dy)) router.push("/chat");
  }

  async function handleSave() {
    if (busy) return;
    const phoneValue = phoneFromValue(phone);
    if (!cleanName(firstName)) {
      setError("Введите имя");
      return;
    }
    if (phoneValue === undefined) {
      setError(`Номер введён не полностью: нужно ${phone.country.digits} цифр после +${phone.country.code}`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          firstName: cleanName(firstName),
          lastName: cleanName(lastName),
          phone: phoneValue,
          bio,
          ...value,
        }),
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(data.error ?? "Не получилось сохранить");
        return;
      }
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      setEditing(false);
      router.refresh();
    } catch {
      setError("Нет связи с сервером");
    } finally {
      setBusy(false);
    }
  }

  // Добавить в контакты или убрать оттуда. Сразу меняем кнопку, при
  // ошибке возвращаем как было.
  async function toggleContact() {
    if (contactBusy) return;
    const next = !isContact;
    setContactBusy(true);
    setIsContact(next);
    setError(null);
    try {
      const response = await fetch("/api/contacts", {
        method: next ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: profile.username }),
      });
      if (!response.ok) throw new Error(String(response.status));
    } catch {
      setIsContact(!next);
      setError(next ? "Не получилось добавить в контакты" : "Не получилось удалить из контактов");
    } finally {
      setContactBusy(false);
    }
  }

  async function handleWrite() {
    if (dmBusy) return;
    setDmBusy(true);
    try {
      const response = await fetch("/api/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: profile.username }),
      });
      const data = (await response.json()) as { chatId?: string };
      if (data.chatId) {
        sessionStorage.setItem("kilin:selectChat", data.chatId);
        router.push("/chat");
      }
    } finally {
      setDmBusy(false);
    }
  }

  return (
    <main
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      className="flex min-h-dvh flex-col items-center px-6 py-12"
    >
      <div className="w-full max-w-[24rem]">
        <button
          type="button"
          onClick={() => router.push("/chat")}
          aria-label="Назад к чатам"
          title="Назад к чатам"
          className="press -ml-2 mb-6 flex size-9 items-center justify-center rounded-full text-ink-muted transition-colors hover:bg-ink/8 hover:text-ink"
        >
          <ArrowLeftIcon size={21} />
        </button>

        {editing ? (
          <AvatarEditor
            username={profile.username}
            value={value}
            onChange={setValue}
          />
        ) : (
          <div className="flex flex-col items-center">
            <Avatar
              username={profile.username}
              avatar={profile.avatar}
              emoji={profile.emoji}
              color={profile.color}
              gradient={profile.gradient}
              size={112}
            />
            <h1 className="mt-4 flex items-center justify-center gap-1.5 font-display text-[1.4rem] font-semibold tracking-[-0.02em]">
              <span className="truncate">{displayName(profile.username, profile.fullName)}</span>
              {isSupportUsername(profile.username) && <VerifiedBadge size={16} />}
            </h1>
            <p className="text-[0.85rem] text-ink-muted">
              {own ? "это вы" : profile.online ? "в сети" : formatLastSeen(profile.lastSeenAt)}
            </p>
          </div>
        )}

        {editing ? (
          <div className="mt-8 space-y-2">
            <h2 className="mb-2 text-[0.8rem] font-medium uppercase tracking-wide text-ink-muted">
              Имя
            </h2>
            <input
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              maxLength={MAX_NAME_LENGTH}
              autoComplete="given-name"
              aria-label="Имя"
              aria-required
              placeholder="Имя"
              className="field"
            />
            <input
              value={lastName}
              onChange={(e) => setLastName(e.target.value)}
              maxLength={MAX_NAME_LENGTH}
              autoComplete="family-name"
              aria-label="Фамилия, по желанию"
              placeholder="Фамилия (по желанию)"
              className="field"
            />
            <h2 className="mb-2 pt-4 text-[0.8rem] font-medium uppercase tracking-wide text-ink-muted">
              Телефон
            </h2>
            <PhoneField value={phone} onChange={setPhone} disabled={busy} />
            <p className="text-[0.75rem] text-ink-muted">
              Номер видят только те, кого вы добавили в контакты. Чтобы убрать номер — сотрите цифры.
            </p>
          </div>
        ) : (
          <dl className="mt-8 space-y-4">
            <div>
              <dt className="text-[0.8rem] font-medium uppercase tracking-wide text-ink-muted">Логин</dt>
              <dd className="mt-0.5 text-[0.95rem]">@{profile.username}</dd>
            </div>
            {profile.phone && (
              <div>
                <dt className="text-[0.8rem] font-medium uppercase tracking-wide text-ink-muted">Телефон</dt>
                <dd className="mt-0.5 text-[0.95rem] tabular-nums">
                  <a href={`tel:${profile.phone}`} className="link">
                    {formatPhone(profile.phone)}
                  </a>
                </dd>
              </div>
            )}
          </dl>
        )}

        {/* Описание */}
        <div className="mt-8">
          <h2 className="mb-2 text-[0.8rem] font-medium uppercase tracking-wide text-ink-muted">
            О себе
          </h2>
          {editing ? (
            <div>
              <textarea
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                maxLength={280}
                rows={3}
                placeholder="Пара слов о себе…"
                className="field resize-none"
              />
              <p className={`mt-1 text-right text-[0.75rem] ${bio.length >= 280 ? "text-danger" : "text-ink-muted"}`}>
                {bio.length} / 280
              </p>
            </div>
          ) : (
            <p className={`text-[0.95rem] leading-[1.5] ${profile.bio ? "" : "text-ink-muted"}`}>
              {profile.bio || "Описание пока пустое"}
            </p>
          )}
        </div>

        {/* Действия */}
        <div className="mt-8 space-y-2">
          {own && !editing && (
            <div className="flex items-center justify-between gap-3 rounded-control bg-ink/4 px-4 py-3">
              <div className="min-w-0">
                <p className="text-[0.9rem] font-medium">Уведомления</p>
                <p className="truncate text-[0.75rem] text-ink-muted">
                  {notifPermission === "granted"
                    ? "Включены — приходят от иконки на экране «Домой»"
                    : notifPermission === "denied"
                      ? "Запрещены — включите в Настройках iOS"
                      : notifPermission === "na"
                        ? "Недоступны в этом браузере"
                        : "Выключены"}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={notifPermission === "granted"}
                aria-label="Разрешить уведомления"
                disabled={notifPermission === "denied" || notifPermission === "na"}
                onClick={() => {
                  if (notifPermission === "granted") {
                    void disableNotifications();
                    setNotifPermission("default");
                  } else {
                    void enableNotifications();
                  }
                }}
                className={`press relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                  notifPermission === "granted" ? "bg-blue" : "bg-ink/20"
                } ${notifPermission !== "default" ? "opacity-70" : ""}`}
              >
                <span
                  className={`absolute top-1 size-5 rounded-full bg-white shadow transition-all ${
                    notifPermission === "granted" ? "left-6" : "left-1"
                  }`}
                />
              </button>
            </div>
          )}
          {own ? (
            editing ? (
              <>
                <button
                  onClick={handleSave}
                  disabled={busy}
                  className={`press flex w-full items-center justify-center gap-1.5 rounded-control bg-btn px-6 py-3 text-[0.95rem] font-medium text-white ${
                    busy ? "cursor-wait opacity-80" : "hover:opacity-90"
                  }`}
                >
                  {saved && !busy && <CheckIcon size={18} strokeWidth={2.2} />}
                  {busy ? "Сохраняем…" : saved ? "Сохранено" : "Сохранить"}
                </button>
                <button
                  onClick={() => {
                    setEditing(false);
                    setBio(profile.bio);
                    setFirstName(profile.firstName);
                    setLastName(profile.lastName);
                    setPhone(phoneValueFrom(profile.phone));
                    setValue({
                      avatar: profile.avatar,
                      emoji: profile.emoji,
                      color: profile.color,
                      gradient: profile.gradient,
                    });
                    setError(null);
                  }}
                  className="w-full rounded-control px-6 py-3 text-[0.95rem] text-ink-muted hover:text-ink"
                >
                  Отмена
                </button>
              </>
            ) : (
              <button
                onClick={() => setEditing(true)}
                className="press w-full rounded-control bg-btn px-6 py-3 text-[0.95rem] font-medium text-white hover:opacity-90"
              >
                Редактировать профиль
              </button>
            )
          ) : (
            <>
              <button
                onClick={handleWrite}
                disabled={dmBusy}
                className={`press w-full rounded-control bg-btn px-6 py-3 text-[0.95rem] font-medium text-white ${
                  dmBusy ? "cursor-wait opacity-80" : "hover:opacity-90"
                }`}
              >
                {dmBusy ? "Открываем…" : "Написать сообщение"}
              </button>
              {!isSupportUsername(profile.username) && (
                <button
                  onClick={toggleContact}
                  disabled={contactBusy}
                  className={`press flex w-full items-center justify-center gap-2 rounded-control px-6 py-3 text-[0.95rem] ${
                    isContact ? "text-ink-muted hover:text-danger" : "bg-ink/5 font-medium hover:bg-ink/8"
                  }`}
                >
                  {!isContact && <UserPlusIcon size={19} />}
                  {isContact ? "Удалить из контактов" : "Добавить в контакты"}
                </button>
              )}
            </>
          )}
        </div>

        {error && (
          <p role="alert" className="mt-3 text-[0.85rem] text-danger">
            {error}
          </p>
        )}

        <p className="mt-10 text-center text-[0.75rem] text-ink-muted">
          В Kilin с{" "}
          {new Date(profile.memberSince).toLocaleDateString("ru-RU", {
            day: "numeric",
            month: "long",
            year: "numeric",
          })}
        </p>
      </div>
    </main>
  );
}
