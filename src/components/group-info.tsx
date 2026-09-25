"use client";

/*
  Карточка группы (десктоп — всплывает, на мобильном тоже попапом):
  участники, админы, редактирование названия/аватара, добавление людей,
  мьют и выход. Данные — GET /api/chats/[id], действия — POST туда же.
*/

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Avatar } from "@/components/avatar";
import { BellIcon, BellOffIcon, LogoutIcon } from "@/components/icons";
import type { ChatInfo } from "@/lib/chat-store";

const MAX_GROUP_AVATAR_BYTES = 300_000;

function compressImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    void (async () => {
      try {
        const bitmap = await createImageBitmap(file);
        const maxSide = 256;
        const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(bitmap.width * scale);
        canvas.height = Math.round(bitmap.height * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("no ctx");
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.85));
      } catch {
        reject(new Error("read failed"));
      }
    })();
  });
}

type Props = {
  chatId: string;
  onClose: () => void;
  onUpdated: () => void; // список чатов поменялся — обновить сайдбар
  onLeft: () => void; // вышли из группы — закрыть чат
};

export function GroupInfoPopup({ chatId, onClose, onUpdated, onLeft }: Props) {
  const [info, setInfo] = useState<ChatInfo | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [addingNames, setAddingNames] = useState("");
  const [confirmLeave, setConfirmLeave] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  // Загрузка без setState: состояние выставляет вызывающий.
  const fetchChat = useCallback(async (): Promise<ChatInfo | null> => {
    try {
      const response = await fetch(`/api/chats/${chatId}`);
      if (response.status === 401) {
        router.push("/");
        return null;
      }
      if (!response.ok) throw new Error(String(response.status));
      const data = (await response.json()) as { chat: ChatInfo };
      return data.chat;
    } catch {
      return null;
    }
  }, [chatId, router]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const chat = await fetchChat();
      if (!alive) return;
      if (chat) {
        setInfo(chat);
        setError(null);
      } else {
        setFailed(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, [fetchChat]);

  // Перечитать после действия.
  async function refresh() {
    const chat = await fetchChat();
    if (chat) {
      setInfo(chat);
      setError(null);
    } else {
      setFailed(true);
    }
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function act(body: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/chats/${chatId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) {
        setError(data.error ?? "Не получилось");
        return false;
      }
      await refresh();
      onUpdated();
      return true;
    } catch {
      setError("Нет связи с сервером");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function saveTitle() {
    if (titleDraft === null) return;
    const title = titleDraft.trim();
    setTitleDraft(null);
    if (!title || title === info?.title) return;
    await act({ action: "update", title });
  }

  async function pickAvatar(file: File) {
    const dataUrl = await compressImage(file);
    if (dataUrl.length > MAX_GROUP_AVATAR_BYTES) {
      setError("Аватарка слишком большая");
      return;
    }
    await act({ action: "update", avatar: dataUrl });
  }

  async function addMembers() {
    const names = addingNames
      .split(/[,\s]+/)
      .map((n) => n.trim())
      .filter(Boolean);
    if (names.length === 0) return;
    setAddingNames("");
    await act({ action: "addMembers", usernames: names });
  }

  async function leave() {
    const ok = await act({ action: "leave" });
    if (ok) onLeft();
  }

  return (
    <div className="viewport-fixed z-50 flex items-center justify-center p-6">
      <button
        type="button"
        aria-label="Закрыть информацию о группе"
        onClick={onClose}
        className="popup-backdrop absolute inset-0 cursor-default bg-ink/25 backdrop-blur-sm"
      />
      <div className="popup-enter relative flex max-h-full w-full max-w-[22rem] flex-col rounded-[24px] bg-card p-6 shadow-[0_24px_80px_rgba(16,20,24,0.28)] ring-1 ring-ink/8">
        {failed ? (
          <p role="alert" className="py-4 text-center text-[0.9rem] text-danger">
            Информация о группе недоступна
          </p>
        ) : !info ? (
          <div className="flex flex-col items-center gap-3 py-8">
            <span className="spinner size-6 animate-spin rounded-full border-2 border-ink/15 border-t-ink" />
          </div>
        ) : (
          <>
            <div className="flex flex-col items-center text-center">
              <button
                type="button"
                onClick={() => info.isAdmin && avatarInputRef.current?.click()}
                className={info.isAdmin ? "cursor-pointer" : "cursor-default"}
                title={info.isAdmin ? "Сменить фото группы" : undefined}
              >
                <Avatar
                  username={info.title}
                  avatar={info.avatar}
                  emoji={info.emoji}
                  color={info.color}
                  gradient={info.gradient}
                  size={80}
                />
              </button>
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void pickAvatar(file);
                  e.target.value = "";
                }}
              />
              <div className="mt-3 flex w-full items-center justify-center gap-2">
                {titleDraft !== null ? (
                  <input
                    autoFocus
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onBlur={() => void saveTitle()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void saveTitle();
                      if (e.key === "Escape") setTitleDraft(null);
                    }}
                    maxLength={60}
                    className="field !py-1.5 text-center text-[1.05rem] font-semibold"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => info.isAdmin && setTitleDraft(info.title)}
                    className={`max-w-full truncate font-display text-[1.25rem] font-semibold tracking-[-0.02em] ${
                      info.isAdmin ? "hover:underline" : "cursor-default"
                    }`}
                    title={info.isAdmin ? "Переименовать группу" : undefined}
                  >
                    {info.title}
                  </button>
                )}
              </div>
              <p className="text-[0.85rem] text-ink-muted">
                {info.membersCount} участник{getPluralSuffix(info.membersCount)}
              </p>
            </div>

            {/* Список участников */}
            <div className="mt-5 min-h-0 flex-1 overflow-y-auto">
              {info.members.map((member) => (
                <div key={member.id} className="flex items-center gap-3 rounded-[12px] px-1 py-1.5">
                  <Avatar
                    username={member.username ?? "?"}
                    avatar={member.avatar}
                    emoji={member.emoji}
                    color={member.color}
                    gradient={member.gradient}
                    size={36}
                  />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 truncate text-[0.9rem] font-medium">
                      <span className="truncate">{member.fullName ?? member.username ?? "Пользователь"}</span>
                      {member.admin && (
                        <span className="shrink-0 rounded-full bg-blue/12 px-1.5 py-px text-[0.65rem] font-medium text-blue-deep">
                          админ
                        </span>
                      )}
                    </p>
                    <p className="text-[0.72rem] text-ink-muted">
                      {member.online ? "в сети" : "был(а) недавно"}
                    </p>
                  </div>
                  {info.isAdmin && (
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void act({ action: "setAdmin", memberId: member.id, admin: !member.admin })}
                        disabled={busy}
                        title={member.admin ? "Снять админа" : "Сделать админом"}
                        className="press rounded-full px-2 py-1 text-[0.72rem] text-ink-muted hover:bg-ink/8 hover:text-ink disabled:opacity-40"
                      >
                        {member.admin ? "снять" : "+админ"}
                      </button>
                      {!member.admin && (
                        <button
                          type="button"
                          onClick={() => void act({ action: "removeMember", memberId: member.id })}
                          disabled={busy}
                          title="Исключить из группы"
                          className="press rounded-full px-2 py-1 text-[0.72rem] text-danger hover:bg-danger/10 disabled:opacity-40"
                        >
                          исключить
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Добавление участников — только админ */}
            {info.isAdmin && (
              <div className="mt-4 border-t border-ink/8 pt-4">
                <input
                  value={addingNames}
                  onChange={(e) => setAddingNames(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void addMembers();
                    }
                  }}
                  placeholder="@имя участника (можно несколько через запятую)"
                  className="field !py-2 text-[0.85rem]"
                />
                <button
                  type="button"
                  onClick={() => void addMembers()}
                  disabled={busy || !addingNames.trim()}
                  className="press mt-2 w-full rounded-[10px] bg-btn px-3 py-2 text-[0.85rem] font-medium text-white disabled:opacity-40"
                >
                  Добавить участников
                </button>
              </div>
            )}

            {error && (
              <p role="alert" className="mt-3 text-[0.78rem] text-danger">
                {error}
              </p>
            )}

            {/* Мьют и выход */}
            <div className="mt-4 border-t border-ink/8 pt-3">
              <button
                type="button"
                onClick={() => void act({ action: info.muted ? "unmute" : "mute" })}
                disabled={busy}
                className="flex w-full items-center gap-2.5 rounded-[10px] px-2 py-2 text-left text-[0.85rem] hover:bg-ink/5"
              >
                {info.muted ? (
                  <BellIcon size={18} className="text-ink-muted" />
                ) : (
                  <BellOffIcon size={18} className="text-ink-muted" />
                )}
                {info.muted ? "Включить уведомления" : "Отключить уведомления"}
              </button>
              {confirmLeave ? (
                <div className="mt-1 flex gap-1">
                  <button
                    type="button"
                    onClick={() => void leave()}
                    disabled={busy}
                    className="flex-1 rounded-[8px] bg-danger/10 px-2 py-1.5 text-[0.8rem] font-medium text-danger hover:bg-danger/20"
                  >
                    Выйти
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmLeave(false)}
                    className="flex-1 rounded-[8px] px-2 py-1.5 text-[0.8rem] text-ink-muted hover:bg-ink/5"
                  >
                    Отмена
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmLeave(true)}
                  className="flex w-full items-center gap-2.5 rounded-[10px] px-2 py-2 text-left text-[0.85rem] text-danger hover:bg-danger/8"
                >
                  <LogoutIcon size={18} />
                  Покинуть группу
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function getPluralSuffix(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod100 >= 11 && mod100 <= 14) return "ьников";
  if (mod10 === 1) return "";
  if (mod10 >= 2 && mod10 <= 4) return "ьника";
  return "ьников";
}
