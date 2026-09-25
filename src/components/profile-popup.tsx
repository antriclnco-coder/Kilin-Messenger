"use client";

/*
  Всплывающая карточка профиля (десктоп): появляется по клику на имя/аватар
  в чате, без перехода на отдельную страницу. Данные тянутся из
  /api/profile/[username]. На мобильном профиль по-прежнему открывается
  страницей — там жест «назад» привычнее.
*/

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Avatar } from "@/components/avatar";
import { UserPlusIcon } from "@/components/icons";
import { VerifiedBadge } from "@/components/verified";
import { formatPhone } from "@/lib/phone";
import { displayName, isSupportUsername } from "@/lib/support";
import type { ProfileData } from "@/app/profile/[username]/profile-view";

function formatLastSeen(ts: number | null): string {
  if (!ts) return "не в сети";
  const date = new Date(ts);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return `был(а) в сети в ${date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`;
  }
  return `был(а) в сети ${date.toLocaleDateString("ru-RU", { day: "numeric", month: "short" })}`;
}

type Props = {
  username: string;
  onClose: () => void;
  // «Написать сообщение» — чат создаётся, попап зовёт колбэк с его id.
  onWrite?: (chatId: string) => void;
};

export function ProfilePopup({ username, onClose, onWrite }: Props) {
  const [data, setData] = useState<{ profile: ProfileData; own: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const [dmBusy, setDmBusy] = useState(false);
  const [contactBusy, setContactBusy] = useState(false);
  const router = useRouter();

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const response = await fetch(`/api/profile/${encodeURIComponent(username)}`);
        if (!response.ok) throw new Error(String(response.status));
        const json = (await response.json()) as { profile: ProfileData; own: boolean };
        if (alive) setData(json);
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [username]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Добавить в контакты или убрать: кнопка меняется сразу, при ошибке — обратно.
  async function toggleContact() {
    if (contactBusy || !data) return;
    const next = !data.profile.isContact;
    const setContact = (value: boolean) =>
      setData((d) => (d ? { ...d, profile: { ...d.profile, isContact: value } } : d));
    setContactBusy(true);
    setContact(next);
    try {
      const response = await fetch("/api/contacts", {
        method: next ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: data.profile.username }),
      });
      if (!response.ok) throw new Error(String(response.status));
    } catch {
      setContact(!next);
    } finally {
      setContactBusy(false);
    }
  }

  async function handleWrite() {
    if (dmBusy || !data) return;
    setDmBusy(true);
    try {
      const response = await fetch("/api/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: data.profile.username }),
      });
      const json = (await response.json()) as { chatId?: string };
      if (json.chatId) onWrite?.(json.chatId);
    } finally {
      setDmBusy(false);
    }
  }

  return (
    <div className="viewport-fixed z-50 flex items-center justify-center p-6">
      {/* Затемнение с блюром — клик мимо карточки закрывает */}
      <button
        type="button"
        aria-label="Закрыть профиль"
        onClick={onClose}
        className="popup-backdrop absolute inset-0 cursor-default bg-ink/25 backdrop-blur-sm"
      />
      <div className="popup-enter relative w-full max-w-[21rem] rounded-[24px] bg-card p-6 shadow-[0_24px_80px_rgba(16,20,24,0.28)] ring-1 ring-ink/8">
        {failed ? (
          <p role="alert" className="py-4 text-center text-[0.9rem] text-danger">
            Профиль недоступен
          </p>
        ) : !data ? (
          <div className="flex flex-col items-center gap-3 py-8">
            <span className="spinner size-6 animate-spin rounded-full border-2 border-ink/15 border-t-ink" />
          </div>
        ) : (
          <>
            <div className="flex flex-col items-center text-center">
              <Avatar
                username={data.profile.username}
                avatar={data.profile.avatar}
                emoji={data.profile.emoji}
                color={data.profile.color}
                gradient={data.profile.gradient}
                size={88}
              />
              <h2 className="mt-3 flex items-center gap-1.5 font-display text-[1.25rem] font-semibold tracking-[-0.02em]">
                <span className="truncate">{displayName(data.profile.username, data.profile.fullName)}</span>
                {isSupportUsername(data.profile.username) && <VerifiedBadge size={16} />}
              </h2>
              <p className="text-[0.85rem] text-ink-muted">
                {data.own
                  ? "это вы"
                  : data.profile.online
                    ? "в сети"
                    : formatLastSeen(data.profile.lastSeenAt)}
              </p>
            </div>

            <dl className="mt-5 space-y-3 rounded-[14px] bg-ink/4 px-4 py-3">
              <div>
                <dt className="text-[0.7rem] font-medium uppercase tracking-wide text-ink-muted">Логин</dt>
                <dd className="text-[0.9rem]">@{data.profile.username}</dd>
              </div>
              {data.profile.phone && (
                <div>
                  <dt className="text-[0.7rem] font-medium uppercase tracking-wide text-ink-muted">Телефон</dt>
                  <dd className="text-[0.9rem] tabular-nums">
                    <a href={`tel:${data.profile.phone}`} className="link">
                      {formatPhone(data.profile.phone)}
                    </a>
                  </dd>
                </div>
              )}
            </dl>

            {data.profile.bio && (
              <div className="mt-2 rounded-[14px] bg-ink/4 px-4 py-3">
                <h3 className="mb-0.5 text-[0.7rem] font-medium uppercase tracking-wide text-ink-muted">
                  О себе
                </h3>
                <p className="text-[0.9rem] leading-[1.5]">{data.profile.bio}</p>
              </div>
            )}

            <div className="mt-6">
              {data.own ? (
                <button
                  onClick={() => {
                    onClose();
                    router.push(`/profile/${data.profile.username}`);
                  }}
                  className="press w-full rounded-control bg-btn px-6 py-3 text-[0.95rem] font-medium text-white hover:opacity-90"
                >
                  Редактировать профиль
                </button>
              ) : (
                <button
                  onClick={handleWrite}
                  disabled={dmBusy}
                  className={`press w-full rounded-control bg-btn px-6 py-3 text-[0.95rem] font-medium text-white ${
                    dmBusy ? "cursor-wait opacity-80" : "hover:opacity-90"
                  }`}
                >
                  {dmBusy ? "Открываем…" : "Написать сообщение"}
                </button>
              )}
              {!data.own && !isSupportUsername(data.profile.username) && (
                <button
                  onClick={toggleContact}
                  disabled={contactBusy}
                  className={`press mt-2 flex w-full items-center justify-center gap-2 rounded-control px-6 py-3 text-[0.95rem] ${
                    data.profile.isContact
                      ? "text-ink-muted hover:text-danger"
                      : "bg-ink/5 font-medium hover:bg-ink/8"
                  }`}
                >
                  {!data.profile.isContact && <UserPlusIcon size={19} />}
                  {data.profile.isContact ? "Удалить из контактов" : "Добавить в контакты"}
                </button>
              )}
            </div>

            <p className="mt-5 text-center text-[0.75rem] text-ink-muted">
              В Kilin с{" "}
              {new Date(data.profile.memberSince).toLocaleDateString("ru-RU", {
                day: "numeric",
                month: "long",
                year: "numeric",
              })}
            </p>
          </>
        )}
      </div>
    </div>
  );
}
