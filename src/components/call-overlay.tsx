"use client";

/*
  Экран звонка: оверлей поверх чата. Состояния — входящий (мелодия +
  принять/отклонить), исходящий (гудки + отмена), соединение, разговор
  (таймер, качество связи, микрофон, сброс) и финал с причиной.
  Разговор можно свернуть в плашку и переписываться, не кладя трубку.
  Фон всегда тёмный, независимо от темы, — как у системной звонилки.
*/

import type { ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import type { AvatarValue } from "@/lib/palette";
import type { CallPhase, CallQuality } from "@/lib/call-client";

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
  quality: CallQuality;
  minimized: boolean;
  onToggleMute: () => void;
  onAccept: () => void;
  onDecline: () => void;
  onEnd: () => void;
  onMinimize: () => void;
  onExpand: () => void;
};

const HANDSET =
  "M6.62 10.79a15.05 15.05 0 0 0 6.59 6.59l2.2-2.2a1 1 0 0 1 1.02-.24 11.36 11.36 0 0 0 3.57.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1C10.4 21 3 13.6 3 4.5a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02l-2.2 2.2z";

function Handset({ down = false, size = 26 }: { down?: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" style={down ? { transform: "rotate(135deg)" } : undefined}>
      <path d={HANDSET} />
    </svg>
  );
}

function MicIcon({ off }: { off: boolean }) {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {off ? (
        <>
          <line x1="2" y1="2" x2="22" y2="22" />
          <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V5a3 3 0 0 0-5.94-.6" />
          <path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23" />
        </>
      ) : (
        <>
          <path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
          <path d="M19 10v1a7 7 0 0 1-14 0v-1" />
        </>
      )}
      <line x1="12" y1="19" x2="12" y2="22" />
    </svg>
  );
}

// Три столбика «сети»: заполненные — сколько связи есть.
function SignalBars({ level }: { level: 1 | 2 | 3 }) {
  return (
    <svg width="14" height="12" viewBox="0 0 14 12" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <rect
          key={i}
          x={i * 5}
          y={8 - i * 4}
          width="3.5"
          height={4 + i * 4}
          rx="1"
          fill="currentColor"
          opacity={i < level ? 1 : 0.3}
        />
      ))}
    </svg>
  );
}

function RoundButton({
  label,
  onClick,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  className: string;
  children: ReactNode;
}) {
  return (
    <div className="flex w-20 flex-col items-center gap-2">
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className={`press flex size-16 items-center justify-center rounded-full transition-colors ${className}`}
      >
        {children}
      </button>
      <span className="text-[0.8rem] text-white/75">{label}</span>
    </div>
  );
}

export function CallOverlay({
  phase,
  peerName,
  peerAvatar,
  muted,
  seconds,
  note,
  quality,
  minimized,
  onToggleMute,
  onAccept,
  onDecline,
  onEnd,
  onMinimize,
  onExpand,
}: Props) {
  if (phase === "idle") return null;

  const statusText =
    note ??
    (phase === "incoming"
      ? "Входящий аудиозвонок"
      : phase === "calling"
        ? "Вызов…"
        : phase === "connecting"
          ? "Соединение…"
          : formatCallTime(seconds));

  const canMinimize = phase === "calling" || phase === "connecting" || phase === "active";

  // Свёрнутый звонок: плашка под шапкой чата, тап — развернуть обратно.
  if (minimized && canMinimize) {
    return (
      <div className="fixed left-1/2 top-[calc(var(--chat-head)_+_0.5rem)] z-[60] flex -translate-x-1/2 items-center gap-1 rounded-full bg-emerald-600 py-1 pl-1 pr-1 text-white shadow-lg">
        <button
          type="button"
          onClick={onExpand}
          aria-label="Вернуться к звонку"
          className="flex items-center gap-2 rounded-full py-1 pl-2 pr-3 text-[0.875rem] font-medium"
        >
          <span className="size-2 animate-pulse rounded-full bg-white" />
          <span className="max-w-[9rem] truncate">{peerName}</span>
          <span className="tabular-nums text-white/85">
            {quality === "lost" ? "нет связи" : phase === "active" ? formatCallTime(seconds) : statusText}
          </span>
        </button>
        <button
          type="button"
          onClick={onEnd}
          aria-label="Завершить звонок"
          className="press flex size-8 items-center justify-center rounded-full bg-danger text-white"
        >
          <Handset down size={16} />
        </button>
      </div>
    );
  }

  return (
    <div className="call-screen fixed inset-0 z-[60] flex flex-col items-center justify-between">
      {/* Верх: свернуть и подпись */}
      <div className="flex w-full items-center justify-between px-4 pt-[max(1rem,var(--safe-top))]">
        {canMinimize ? (
          <button
            type="button"
            onClick={onMinimize}
            aria-label="Свернуть звонок"
            className="press flex size-10 items-center justify-center rounded-full bg-white/10 text-white"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
        ) : (
          <span className="size-10" />
        )}
        <span className="flex items-center gap-1.5 text-[0.8rem] text-white/60">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="4" y="11" width="16" height="10" rx="2" />
            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
          </svg>
          Аудиозвонок Kilin
        </span>
        <span className="size-10" />
      </div>

      {/* Центр: кто и что происходит */}
      <div className="flex flex-1 flex-col items-center justify-center gap-5 px-6 text-center">
        <div className={`rounded-full ${phase === "incoming" || phase === "calling" ? "call-rings" : ""}`}>
          <Avatar
            username={peerName}
            avatar={peerAvatar.avatar}
            emoji={peerAvatar.emoji}
            color={peerAvatar.color}
            gradient={peerAvatar.gradient}
            size={120}
          />
        </div>
        <div className="flex flex-col items-center gap-1.5">
          <h2 className="max-w-[80vw] truncate font-display text-[1.75rem] font-semibold tracking-[-0.02em]">
            {peerName}
          </h2>
          <p
            className={`text-[1rem] tabular-nums ${phase === "ended" ? "text-[#ff8a80]" : "text-white/70"}`}
            aria-live="polite"
          >
            {statusText}
          </p>
          {phase === "active" && quality !== "good" && (
            <span
              className={`mt-1 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[0.8rem] font-medium ${
                quality === "lost" ? "bg-white/12 text-white" : "bg-amber-400/15 text-amber-300"
              }`}
            >
              {quality === "lost" ? (
                <span className="size-3 animate-spin rounded-full border-2 border-white/30 border-t-white" />
              ) : (
                <SignalBars level={1} />
              )}
              {quality === "lost" ? "Восстанавливаем связь…" : "Слабая связь"}
            </span>
          )}
          {phase === "active" && muted && quality === "good" && (
            <span className="mt-1 text-[0.8rem] text-white/55">Ваш микрофон выключен</span>
          )}
        </div>
      </div>

      {/* Низ: управление */}
      <div className="flex min-h-[8.5rem] items-start justify-center gap-10 pb-[max(3rem,var(--safe-bottom))]">
        {phase === "incoming" && (
          <>
            <RoundButton label="Отклонить" onClick={onDecline} className="bg-danger text-white">
              <Handset down />
            </RoundButton>
            <RoundButton label="Принять" onClick={onAccept} className="call-pulse bg-emerald-500 text-white">
              <Handset />
            </RoundButton>
          </>
        )}

        {(phase === "calling" || phase === "connecting") && (
          <RoundButton label="Отменить" onClick={onEnd} className="bg-danger text-white">
            <Handset down />
          </RoundButton>
        )}

        {phase === "active" && (
          <>
            <RoundButton
              label={muted ? "Микрофон выкл." : "Микрофон"}
              onClick={onToggleMute}
              className={muted ? "bg-white text-[#101418]" : "bg-white/15 text-white"}
            >
              <MicIcon off={muted} />
            </RoundButton>
            <RoundButton label="Завершить" onClick={onEnd} className="bg-danger text-white">
              <Handset down />
            </RoundButton>
          </>
        )}

        {phase === "ended" && (
          <RoundButton label="Закрыть" onClick={onEnd} className="bg-white/15 text-white">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </RoundButton>
        )}
      </div>
    </div>
  );
}
