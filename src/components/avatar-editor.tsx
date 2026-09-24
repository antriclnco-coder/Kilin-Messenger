"use client";

import { useRef, useState } from "react";
import { Avatar } from "@/components/avatar";
import {
  AVATAR_COLORS,
  AVATAR_EMOJI,
  AVATAR_GRADIENTS,
  type AvatarValue,
} from "@/lib/palette";

type Tab = "photo" | "emoji" | "background";

// Файл → квадратный data-URL 256×256 (canvas), чтобы аватарки не раздували базу.
async function fileToAvatarDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas недоступен");
  ctx.drawImage(
    bitmap,
    (bitmap.width - side) / 2,
    (bitmap.height - side) / 2,
    side,
    side,
    0,
    0,
    256,
    256,
  );
  return canvas.toDataURL("image/jpeg", 0.82);
}

const TABS: { id: Tab; label: string }[] = [
  { id: "photo", label: "Фото" },
  { id: "emoji", label: "Смайлик" },
  { id: "background", label: "Фон" },
];

// Редактор аватара: превью + табы Фото / Смайлик / Фон (градиенты и свой цвет).
// Управляемый: значение и изменения отдаёт родитель через value/onChange.
export function AvatarEditor({
  username,
  value,
  onChange,
  size = 112,
}: {
  username: string;
  value: AvatarValue;
  onChange: (value: AvatarValue) => void;
  size?: number;
}) {
  const [tab, setTab] = useState<Tab>("photo");
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function handleFile(file: File) {
    try {
      onChange({ ...value, avatar: await fileToAvatarDataUrl(file) });
      setError(null);
    } catch {
      setError("Не удалось прочитать картинку");
    }
  }

  return (
    <div className="flex flex-col items-center">
      {/* Живое превью — то же, что увидят другие */}
      <button
        type="button"
        onClick={() => tab === "photo" && fileRef.current?.click()}
        title={tab === "photo" ? "Выбрать файл" : undefined}
        className={`rounded-full transition-shadow hover:shadow-[0_0_0_4px_rgb(16_20_24/0.08)] ${
          tab === "photo" ? "cursor-pointer" : "cursor-default"
        }`}
      >
        <Avatar username={username} {...value} size={size} />
      </button>

      {tab === "photo" && value.avatar && (
        <button
          type="button"
          onClick={() => onChange({ ...value, avatar: null })}
          className="mt-2 text-[0.8rem] text-ink-muted hover:text-ink"
        >
          Убрать фото
        </button>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleFile(file);
        }}
      />

      {/* Табы */}
      <div className="mt-5 flex gap-1 rounded-full bg-ink/5 p-1">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-full px-4 py-1.5 text-[0.85rem] font-medium transition-colors ${
              tab === t.id ? "bg-card text-ink shadow-sm" : "text-ink-muted hover:text-ink"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Содержимое таба */}
      <div className="mt-4 w-full">
        {tab === "photo" && (
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="w-full rounded-[12px] border border-dashed border-ink/20 px-4 py-4 text-[0.85rem] text-ink-muted hover:border-ink/40 hover:text-ink"
          >
            Выбрать картинку — обрежем в круг и сожмём
          </button>
        )}

        {tab === "emoji" && (
          <div className="grid grid-cols-8 gap-1">
            {AVATAR_EMOJI.map((e) => (
              <button
                key={e}
                type="button"
                onClick={() => onChange({ ...value, emoji: e })}
                className={`press flex aspect-square items-center justify-center rounded-full text-[1.3rem] transition-colors hover:bg-ink/8 ${
                  value.emoji === e ? "bg-ink/8 ring-1 ring-ink" : ""
                }`}
              >
                {e}
              </button>
            ))}
          </div>
        )}

        {tab === "background" && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {AVATAR_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Цвет ${c}`}
                  onClick={() => onChange({ ...value, color: c, gradient: null })}
                  style={{ backgroundColor: c }}
                  className={`size-8 rounded-full transition-transform hover:scale-110 ${
                    value.color === c && value.gradient === null
                      ? "ring-2 ring-ink ring-offset-2"
                      : ""
                  }`}
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              {AVATAR_GRADIENTS.map((g, i) => (
                <button
                  key={g}
                  type="button"
                  aria-label={`Градиент ${i + 1}`}
                  onClick={() => onChange({ ...value, gradient: i, color: null })}
                  style={{ background: g }}
                  className={`size-8 rounded-full transition-transform hover:scale-110 ${
                    value.gradient === i ? "ring-2 ring-ink ring-offset-2" : ""
                  }`}
                />
              ))}
            </div>
            <p className="text-[0.75rem] text-ink-muted">
              Фон виден под смайликом и инициалами; фото закрывает его целиком.
            </p>
          </div>
        )}
      </div>

      {error && (
        <p role="alert" className="mt-3 text-[0.85rem] text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
