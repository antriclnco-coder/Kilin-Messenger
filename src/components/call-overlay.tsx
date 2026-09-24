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
import {
  ChevronDownIcon,
  CloseIcon,
  LockIcon,
  MicIcon,
  MicOffIcon,
  PhoneEndIcon,
  PhoneIcon,
  SignalIcon,
} from "@/components/icons";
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
          <PhoneEndIcon size={17} strokeWidth={2} />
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
            <ChevronDownIcon size={22} />
          </button>
        ) : (
          <span className="size-10" />
        )}
        <span className="flex items-center gap-1.5 text-[0.8rem] text-white/60">
          <LockIcon size={13} strokeWidth={2} />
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
                <SignalIcon level={1} size={14} />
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
              <PhoneEndIcon size={28} />
            </RoundButton>
            <RoundButton label="Принять" onClick={onAccept} className="call-pulse bg-emerald-500 text-white">
              <PhoneIcon size={28} />
            </RoundButton>
          </>
        )}

        {(phase === "calling" || phase === "connecting") && (
          <RoundButton label="Отменить" onClick={onEnd} className="bg-danger text-white">
            <PhoneEndIcon size={28} />
          </RoundButton>
        )}

        {phase === "active" && (
          <>
            <RoundButton
              label={muted ? "Микрофон выкл." : "Микрофон"}
              onClick={onToggleMute}
              className={muted ? "bg-white text-[#101418]" : "bg-white/15 text-white"}
            >
              {muted ? <MicOffIcon size={28} /> : <MicIcon size={28} />}
            </RoundButton>
            <RoundButton label="Завершить" onClick={onEnd} className="bg-danger text-white">
              <PhoneEndIcon size={28} />
            </RoundButton>
          </>
        )}

        {phase === "ended" && (
          <RoundButton label="Закрыть" onClick={onEnd} className="bg-white/15 text-white">
            <CloseIcon size={26} />
          </RoundButton>
        )}
      </div>
    </div>
  );
}
