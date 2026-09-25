"use client";

/*
  Альбомы: несколько фото и видео, отправленных вместе, — одна сетка в
  пузыре (как в Telegram), и полноэкранный просмотр с листанием.
  Раскладка по рядам та же, что в iOS-клиенте (AlbumLayout.rows).
*/

import { useEffect } from "react";
import { ArrowLeftIcon, CloseIcon, PlayIcon } from "@/components/icons";

type MediaKind = "image" | "video" | "audio";
type MediaView = { kind: MediaKind; name: string; url: string };

export function isVisualMedia(view: { kind: MediaKind } | null | undefined): boolean {
  return view?.kind === "image" || view?.kind === "video";
}

// Сколько плиток в каждом ряду: 2 → [2], 3 → [1, 2], 4 → [2, 2],
// дальше ряды по три, а остаток — парами сверху.
export function albumRows(count: number): number[] {
  if (count <= 2) return [count];
  if (count === 3) return [1, 2];
  if (count === 4) return [2, 2];
  const rest = count % 3;
  const lead = rest === 1 ? [2, 2] : rest === 2 ? [2] : [];
  const leadCount = lead.reduce((a, b) => a + b, 0);
  return [...lead, ...Array<number>((count - leadCount) / 3).fill(3)];
}

// Высота ряда по числу плиток в нём: одна — крупно, три — мельче.
const ROW_HEIGHT: Record<number, string> = { 1: "h-44", 2: "h-32", 3: "h-24" };

export function AlbumGrid({
  items,
  onOpen,
}: {
  items: { id: string; attachment: MediaView | null }[];
  onOpen: (index: number) => void;
}) {
  // Ряды с номером первой плитки каждого.
  const rows = albumRows(items.length).map((size, row, all) => ({
    size,
    row,
    offset: all.slice(0, row).reduce((a, b) => a + b, 0),
  }));
  return (
    <div className="my-1 flex w-[min(20rem,64vw)] flex-col gap-0.5 overflow-hidden rounded-[12px]">
      {rows.map(({ size, row, offset }) => {
        const slice = items.slice(offset, offset + size);
        return (
          <div key={row} className={`flex gap-0.5 ${ROW_HEIGHT[size] ?? "h-24"}`}>
            {slice.map((item, i) => (
              <button
                key={item.id}
                type="button"
                aria-label={item.attachment?.kind === "video" ? "Открыть видео" : "Открыть фото"}
                onClick={() => onOpen(offset + i)}
                className="relative min-w-0 flex-1 cursor-zoom-in overflow-hidden bg-ink/8"
              >
                {item.attachment?.kind === "video" ? (
                  <>
                    <video
                      src={item.attachment.url}
                      preload="metadata"
                      muted
                      playsInline
                      className="size-full object-cover"
                    />
                    <span className="absolute inset-0 flex items-center justify-center">
                      <span className="flex size-9 items-center justify-center rounded-full bg-ink/55 text-white">
                        <PlayIcon size={18} />
                      </span>
                    </span>
                  </>
                ) : item.attachment ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={item.attachment.url}
                    alt={item.attachment.name}
                    loading="lazy"
                    className="size-full object-cover"
                  />
                ) : null}
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}

// Миниатюра вложения перед отправкой (data-URL).
export function AttachmentThumb({
  item,
  className = "",
}: {
  item: { kind: MediaKind; dataUrl: string; name: string };
  className?: string;
}) {
  if (item.kind === "video") {
    return (
      <span className={`relative block overflow-hidden ${className}`}>
        <video src={item.dataUrl} muted playsInline className="size-full object-cover" />
        <span className="absolute inset-0 flex items-center justify-center text-white">
          <PlayIcon size={14} />
        </span>
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={item.dataUrl} alt={item.name} className={`object-cover ${className}`} />
  );
}

// Полноэкранный просмотр: клик по фону или Esc — закрыть, стрелки — листать.
export function MediaLightbox({
  items,
  index,
  onIndex,
  onClose,
}: {
  items: MediaView[];
  index: number;
  onIndex: (index: number) => void;
  onClose: () => void;
}) {
  const current = items[index];
  const many = items.length > 1;

  useEffect(() => {
    if (!many) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
      if (e.key === "ArrowRight" && index < items.length - 1) onIndex(index + 1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [many, index, items.length, onIndex]);

  if (!current) return null;
  return (
    <div
      role="dialog"
      aria-label="Просмотр"
      onClick={onClose}
      className="viewport-fixed z-50 flex items-center justify-center bg-ink/85 p-6"
    >
      {current.kind === "video" ? (
        <video
          key={current.url}
          src={current.url}
          controls
          autoPlay
          playsInline
          onClick={(e) => e.stopPropagation()}
          className="max-h-full max-w-full rounded-[12px]"
        />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={current.url} alt={current.name} className="max-h-full max-w-full rounded-[12px]" />
      )}

      <button
        type="button"
        aria-label="Закрыть просмотр"
        onClick={onClose}
        className="press absolute right-4 top-[calc(var(--safe-top,0px)_+_1rem)] flex size-10 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
      >
        <CloseIcon size={20} strokeWidth={2} />
      </button>

      {many && (
        <>
          <span className="absolute left-1/2 top-[calc(var(--safe-top,0px)_+_1.6rem)] -translate-x-1/2 rounded-full bg-white/15 px-3 py-1 text-[0.8rem] text-white tabular-nums">
            {index + 1} из {items.length}
          </span>
          {index > 0 && (
            <button
              type="button"
              aria-label="Предыдущее"
              onClick={(e) => {
                e.stopPropagation();
                onIndex(index - 1);
              }}
              className="press absolute left-3 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
            >
              <ArrowLeftIcon size={22} />
            </button>
          )}
          {index < items.length - 1 && (
            <button
              type="button"
              aria-label="Следующее"
              onClick={(e) => {
                e.stopPropagation();
                onIndex(index + 1);
              }}
              className="press absolute right-3 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25"
            >
              <ArrowLeftIcon size={22} className="rotate-180" />
            </button>
          )}
        </>
      )}
    </div>
  );
}
