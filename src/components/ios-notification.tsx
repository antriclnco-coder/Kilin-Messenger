"use client";

/*
  Баннер уведомления в стиле iOS: стеклянная карточка выезжает сверху,
  клик открывает чат, свайп вверх закрывает. Несколько уведомлений
  складываются стопкой — задние чуть меньше и темнее, как на локскрине.
*/

import { useRef, useState } from "react";
import { Avatar } from "@/components/avatar";
import { VerifiedBadge } from "@/components/verified";

export type NotifItem = {
  key: string;
  chatId: string;
  name: string;
  verified?: boolean;
  body: string;
  time: string;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  leaving?: boolean;
};

const SWIPE_DISMISS = 64; // px вверх, после которых свайп закрывает баннер

type Props = {
  items: NotifItem[];
  onOpen: (chatId: string) => void;
  onDismiss: (key: string) => void;
};

export function IOSNotifications({ items, onOpen, onDismiss }: Props) {
  const visible = items.slice(0, 3);

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-0 z-[60] flex flex-col items-center gap-2 px-3 pt-3"
    >
      {visible.map((item, i) => (
        <div
          key={item.key}
          className={item.leaving ? "notif-exit pointer-events-none" : "notif-enter"}
          style={
            i > 0
              ? {
                  transform: `scale(${1 - i * 0.045})`,
                  filter: `brightness(${1 - i * 0.05})`,
                  zIndex: 10 - i,
                }
              : { zIndex: 10 }
          }
        >
          <Banner item={item} onOpen={onOpen} onDismiss={onDismiss} />
        </div>
      ))}
    </div>
  );
}

function Banner({
  item,
  onOpen,
  onDismiss,
}: {
  item: NotifItem;
  onOpen: (chatId: string) => void;
  onDismiss: (key: string) => void;
}) {
  // null — свайпа нет; число — текущее смещение (только вверх, поэтому ≤ 0).
  const [dragY, setDragY] = useState<number | null>(null);
  const startY = useRef(0);
  const dragged = useRef(false);

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || item.leaving) return;
    startY.current = e.clientY;
    dragged.current = false;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragY(0);
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (dragY === null) return;
    const dy = Math.min(0, e.clientY - startY.current) * 0.9;
    if (dy < -8) dragged.current = true;
    setDragY(dy);
  }

  function onPointerUp() {
    if (dragY === null) return;
    if (dragY < -SWIPE_DISMISS) {
      setDragY(null);
      onDismiss(item.key);
    } else {
      setDragY(null); // пружинка вернёт на место через transition
    }
  }

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`Открыть чат с ${item.name}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClick={() => {
        if (!dragged.current) onOpen(item.chatId);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(item.chatId);
        }
        if (e.key === "Escape") onDismiss(item.key);
      }}
      className="pointer-events-auto w-[min(26rem,calc(100vw-1.5rem))] cursor-default touch-none select-none rounded-[26px] bg-card/75 px-3.5 py-3 shadow-[0_12px_40px_rgba(16,20,24,0.22),0_2px_8px_rgba(16,20,24,0.08)] ring-1 ring-ink/10 backdrop-blur-2xl backdrop-saturate-150"
      style={{
        transform: dragY !== null ? `translateY(${dragY}px)` : "translateY(0)",
        transition: dragY === null ? "transform 260ms cubic-bezier(0.3, 1.3, 0.4, 1)" : "none",
        opacity: dragY !== null ? Math.max(0.4, 1 + dragY / 300) : undefined,
      }}
    >
      <div className="flex items-start gap-3">
        <Avatar
          username={item.name}
          avatar={item.avatar}
          emoji={item.emoji}
          color={item.color}
          gradient={item.gradient}
          size={38}
          className="shrink-0"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1">
              <span className="truncate text-[0.9rem] font-semibold leading-tight">
                {item.name}
              </span>
              {item.verified && <VerifiedBadge size={12} />}
            </span>
            <span className="shrink-0 text-[0.7rem] text-ink-muted">{item.time}</span>
          </div>
          <p className="mt-0.5 line-clamp-2 text-[0.85rem] leading-snug text-ink/85">{item.body}</p>
        </div>
      </div>
      {/* Хваталка, как у системного баннера iOS */}
      <span aria-hidden className="mx-auto mt-2 block h-1 w-9 rounded-full bg-ink/15" />
    </div>
  );
}
