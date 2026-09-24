"use client";

/*
  Экран звонка: оверлей поверх чата. Состояния — входящий (гудки +
  принять/отклонить), исходящий (звоним + отмена), активный (таймер,
  микрофон, сброс). Аватар и имя собеседника приходят из списка чатов.
*/

import { Avatar } from "@/components/avatar";
import type { AvatarValue } from "@/lib/palette";
import type { CallPhase } from "@/lib/call-client";

function formatCallTime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

type Props = {
  phase: CallPhase;
  peerName: string;
  peerAvatar: AvatarValue;
  muted: boolean;
  seconds: number;
  note: string | null;
  onToggleMute: () => void;
  onAccept: () => void;
  onDecline: () => void;
  onEnd: () => void;
};

export function CallOverlay({
  phase,
  peerName,
  peerAvatar,
  muted,
  seconds,
  note,
  onToggleMute,
  onAccept,
  onDecline,
  onEnd,
}: Props) {
  if (phase === "idle") return null;

  const statusText =
    note ??
    (phase === "incoming"
      ? "Входящий звонок"
      : phase === "calling"
        ? "Звоним…"
        : phase === "connecting"
          ? "Соединение…"
          : formatCallTime(seconds));

  return (
    <div className="fixed inset-0 z-[60] flex flex-col items-center justify-between bg-ink/90 backdrop-blur-xl text-white">
      {/* Верх: кто звонит */}
      <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
        <div className={phase === "incoming" || phase === "calling" ? "call-pulse" : ""}>
          <Avatar
            username={peerName}
            avatar={peerAvatar.avatar}
            emoji={peerAvatar.emoji}
            color={peerAvatar.color}
            gradient={peerAvatar.gradient}
            size={112}
          />
        </div>
        <h2 className="font-display text-[1.5rem] font-semibold tracking-[-0.02em]">{peerName}</h2>
        <p className="text-[0.95rem] text-white/70 tabular-nums">{statusText}</p>
      </div>

      {/* Низ: управление */}
      <div className="flex items-center justify-center gap-6 pb-[max(3rem,env(safe-area-inset-bottom))]">
        {phase === "incoming" && (
          <>
            <button
              type="button"
              aria-label="Отклонить"
              onClick={onDecline}
              className="press flex size-16 items-center justify-center rounded-full bg-danger text-white"
            >
              <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1c0 .39-.23.74-.56.9-.98.49-1.87 1.12-2.66 1.85-.18.18-.43.28-.7.28-.28 0-.53-.11-.71-.29L.29 13.08c-.18-.17-.29-.42-.29-.7 0-.28.11-.53.29-.71C3.34 8.78 7.46 7 12 7s8.66 1.78 11.71 4.67c.18.18.29.43.29.71 0 .28-.11.53-.29.7l-2.48 2.48c-.18.18-.43.29-.71.29-.27 0-.52-.1-.7-.28-.79-.73-1.68-1.36-2.66-1.85-.33-.16-.56-.51-.56-.9v-3.1C15.15 9.25 13.6 9 12 9z" />
              </svg>
            </button>
            <button
              type="button"
              aria-label="Принять"
              onClick={onAccept}
              className="press flex size-16 items-center justify-center rounded-full bg-emerald-500 text-white"
            >
              <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor">
                <path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24 11.36 11.36 0 0 0 3.57.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.4 21 3 13.6 3 4.5a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02l-2.2 2.2z" />
              </svg>
            </button>
          </>
        )}

        {(phase === "calling" || phase === "connecting") && (
          <button
            type="button"
            aria-label="Отменить звонок"
            onClick={onEnd}
            className="press flex size-16 items-center justify-center rounded-full bg-danger text-white"
          >
            <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" style={{ transform: "rotate(135deg)" }}>
              <path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24 11.36 11.36 0 0 0 3.57.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.4 21 3 13.6 3 4.5a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02l-2.2 2.2z" />
            </svg>
          </button>
        )}

        {phase === "active" && (
          <>
            <button
              type="button"
              aria-label={muted ? "Включить микрофон" : "Выключить микрофон"}
              onClick={onToggleMute}
              className={`press flex size-16 items-center justify-center rounded-full ${
                muted ? "bg-card text-ink" : "bg-white/15 text-white"
              }`}
            >
              {muted ? (
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="2" y1="2" x2="22" y2="22" />
                  <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V5a3 3 0 0 0-5.94-.6" />
                  <path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23" />
                  <line x1="12" y1="19" x2="12" y2="22" />
                </svg>
              ) : (
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
                  <path d="M19 10v1a7 7 0 0 1-14 0v-1" />
                  <line x1="12" y1="19" x2="12" y2="22" />
                </svg>
              )}
            </button>
            <button
              type="button"
              aria-label="Завершить звонок"
              onClick={onEnd}
              className="press flex size-16 items-center justify-center rounded-full bg-danger text-white"
            >
              <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" style={{ transform: "rotate(135deg)" }}>
                <path d="M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24 11.36 11.36 0 0 0 3.57.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.4 21 3 13.6 3 4.5a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02l-2.2 2.2z" />
              </svg>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
