"use client";

/*
  Папки чатов: создать, переименовать, выбрать чаты, удалить. Список папок
  хранится на сервере (PUT /api/folders) — тот же и в iOS-приложении.
*/

import { useEffect, useState } from "react";
import { Avatar } from "@/components/avatar";
import { CheckIcon, CloseIcon, FolderIcon, TrashIcon } from "@/components/icons";
import { displayName } from "@/lib/support";

export type ChatFolder = { id: string; name: string; emoji: string | null; chatIds: string[] };

type ChatOption = {
  id: string;
  name: string;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
};

const FOLDER_EMOJI = ["💼", "🏠", "❤️", "⭐", "🎓", "🎮", "✈️", "🛒", "📌", "🔥"];

export function FolderEditor({
  folders,
  chats,
  initialFolderId,
  onSave,
  onClose,
}: {
  folders: ChatFolder[];
  chats: ChatOption[];
  initialFolderId: string | null;
  onSave: (folders: ChatFolder[]) => Promise<string | null>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<ChatFolder[]>(folders);
  const [editingId, setEditingId] = useState<string | null>(initialFolderId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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

  const editing = draft.find((f) => f.id === editingId) ?? null;

  function update(id: string, patch: Partial<ChatFolder>) {
    setDraft((list) => list.map((f) => (f.id === id ? { ...f, ...patch } : f)));
    setError(null);
  }

  function addFolder() {
    const folder: ChatFolder = {
      id: `f${Date.now().toString(36)}`,
      name: "",
      emoji: FOLDER_EMOJI[draft.length % FOLDER_EMOJI.length],
      chatIds: [],
    };
    setDraft((list) => [...list, folder]);
    setEditingId(folder.id);
  }

  async function save() {
    if (draft.some((f) => !f.name.trim())) {
      setError("У каждой папки должно быть название");
      return;
    }
    setBusy(true);
    const failure = await onSave(draft.map((f) => ({ ...f, name: f.name.trim() })));
    setBusy(false);
    if (failure) setError(failure);
    else onClose();
  }

  return (
    <div className="viewport-fixed z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Закрыть папки"
        onClick={onClose}
        className="popup-backdrop absolute inset-0 cursor-default bg-ink/25 backdrop-blur-sm"
      />
      <div
        role="dialog"
        aria-label="Папки чатов"
        className="popup-enter relative flex max-h-full w-full max-w-[24rem] flex-col rounded-[24px] bg-card p-5 shadow-[0_24px_80px_rgba(16,20,24,0.28)] ring-1 ring-ink/8"
      >
        <div className="flex items-center justify-between">
          <h2 className="font-display text-[1.05rem] font-semibold tracking-[-0.02em]">
            {editing ? "Папка" : "Папки чатов"}
          </h2>
          <button
            type="button"
            aria-label="Закрыть"
            onClick={onClose}
            className="press flex size-8 items-center justify-center rounded-full text-ink-muted hover:bg-ink/8 hover:text-ink"
          >
            <CloseIcon size={18} />
          </button>
        </div>

        {editing ? (
          <div className="mt-3 flex min-h-0 flex-1 flex-col">
            <input
              autoFocus
              value={editing.name}
              maxLength={24}
              onChange={(e) => update(editing.id, { name: e.target.value })}
              placeholder="Название, например «Работа»"
              className="w-full rounded-[10px] bg-ink/5 px-3 py-2 text-base outline-none placeholder:text-ink-muted focus:bg-ink/8"
            />
            <div className="mt-2 flex flex-wrap gap-1">
              {FOLDER_EMOJI.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  aria-pressed={editing.emoji === emoji}
                  onClick={() => update(editing.id, { emoji })}
                  className={`press flex size-8 items-center justify-center rounded-full text-[1rem] ${
                    editing.emoji === emoji ? "bg-blue/15 ring-1 ring-blue" : "hover:bg-ink/6"
                  }`}
                >
                  {emoji}
                </button>
              ))}
            </div>
            <p className="mt-3 px-1 text-[0.8rem] text-ink-muted">
              Выбрано чатов: {editing.chatIds.length}
            </p>
            <div className="-mx-2 mt-1 min-h-0 flex-1 overflow-y-auto">
              {chats.map((chat) => {
                const checked = editing.chatIds.includes(chat.id);
                return (
                  <button
                    key={chat.id}
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    onClick={() =>
                      update(editing.id, {
                        chatIds: checked
                          ? editing.chatIds.filter((id) => id !== chat.id)
                          : [...editing.chatIds, chat.id],
                      })
                    }
                    className="flex w-full items-center gap-3 rounded-[12px] px-2 py-1.5 text-left hover:bg-ink/5"
                  >
                    <Avatar
                      username={chat.name}
                      avatar={chat.avatar}
                      emoji={chat.emoji}
                      color={chat.color}
                      gradient={chat.gradient}
                      size={32}
                    />
                    <span className="min-w-0 flex-1 truncate text-[0.9rem]">{displayName(chat.name)}</span>
                    <span
                      className={`flex size-5 shrink-0 items-center justify-center rounded-full ${
                        checked ? "bg-blue text-white" : "ring-1 ring-line"
                      }`}
                    >
                      {checked && <CheckIcon size={14} strokeWidth={2.4} />}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setDraft((list) => list.filter((f) => f.id !== editing.id));
                  setEditingId(null);
                }}
                className="press flex items-center gap-1.5 rounded-[10px] px-3 py-2 text-[0.85rem] text-danger hover:bg-danger/8"
              >
                <TrashIcon size={17} />
                Удалить
              </button>
              <span className="flex-1" />
              <button
                type="button"
                onClick={() => {
                  if (!editing.name.trim()) {
                    setError("Назовите папку");
                    return;
                  }
                  setEditingId(null);
                }}
                className="press rounded-[10px] bg-ink/6 px-3 py-2 text-[0.85rem] font-medium hover:bg-ink/10"
              >
                К списку папок
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-3 min-h-0 flex-1 overflow-y-auto">
            {draft.length === 0 && (
              <p className="px-1 py-2 text-[0.85rem] leading-relaxed text-ink-muted">
                Разложите чаты по папкам — «Работа», «Семья», «Учёба». Папки появятся
                над списком чатов, и в iPhone-приложении тоже.
              </p>
            )}
            {draft.map((folder) => (
              <button
                key={folder.id}
                type="button"
                onClick={() => setEditingId(folder.id)}
                className="flex w-full items-center gap-3 rounded-[12px] px-2 py-2 text-left hover:bg-ink/5"
              >
                <span className="flex size-8 items-center justify-center rounded-full bg-ink/6 text-[1rem]">
                  {folder.emoji ?? <FolderIcon size={17} />}
                </span>
                <span className="min-w-0 flex-1 truncate text-[0.9rem]">{folder.name || "Без названия"}</span>
                <span className="text-[0.75rem] text-ink-muted">{folder.chatIds.length}</span>
              </button>
            ))}
            {draft.length < 10 && (
              <button
                type="button"
                onClick={addFolder}
                className="press mt-1 flex w-full items-center gap-3 rounded-[12px] px-2 py-2 text-left text-[0.9rem] text-blue-deep hover:bg-blue/8"
              >
                <span className="flex size-8 items-center justify-center rounded-full bg-blue/10">
                  <FolderIcon size={17} />
                </span>
                Новая папка
              </button>
            )}
          </div>
        )}

        <p className="mt-2 h-4 px-1 text-[0.75rem] text-danger" role="alert">
          {error}
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => void save()}
          className="press mt-1 w-full rounded-control bg-btn px-6 py-2.5 text-[0.95rem] font-medium text-white hover:opacity-90 disabled:opacity-50"
        >
          {busy ? "Сохраняем…" : "Сохранить"}
        </button>
      </div>
    </div>
  );
}
