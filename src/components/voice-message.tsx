"use client";

/*
  Плеер голосового сообщения: настоящая волна (пики считаются из самого
  аудио через decodeAudioData), play/pause, перемотка кликом по волне.
  Цвета берутся из currentColor пузыря — работает и в синих «своих»,
  и в серых входящих.
*/

import { useEffect, useMemo, useRef, useState } from "react";

const BAR_COUNT = 36;

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function VoiceMessage({ src, own }: { src: string; own: boolean }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0); // 0..1
  const [duration, setDuration] = useState<number | null>(null);
  const [peaks, setPeaks] = useState<number[] | null>(null);

  const dataUrlToBuffer = useMemo(
    () => async () => {
      const response = await fetch(src);
      return response.arrayBuffer();
    },
    [src],
  );

  // Волна: декодируем аудио и сводим к BAR_COUNT пикам громкости.
  // Не получилось (старый браузер, странный кодек) — рисуем ровные бары.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const Ctor =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) throw new Error("no audio context");
        const buffer = await dataUrlToBuffer();
        // Контекст нужен только на декодирование — сразу закрываем: браузеры
        // держат их считанные штуки, и в чате с десятком голосовых волна
        // переставала рисоваться.
        const ctx = new Ctor();
        let audio: AudioBuffer;
        try {
          audio = await ctx.decodeAudioData(buffer);
        } finally {
          void ctx.close();
        }
        const data = audio.getChannelData(0);
        const step = Math.floor(data.length / BAR_COUNT) || 1;
        const next: number[] = [];
        for (let i = 0; i < BAR_COUNT; i++) {
          let peak = 0;
          for (let j = i * step; j < (i + 1) * step && j < data.length; j += 16) {
            peak = Math.max(peak, Math.abs(data[j]));
          }
          next.push(peak);
        }
        const max = Math.max(...next, 0.01);
        if (alive) {
          setPeaks(next.map((p) => Math.max(0.12, p / max)));
          setDuration(audio.duration);
        }
      } catch {
        if (alive) setPeaks(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [dataUrlToBuffer]);

  // Пока длительность неизвестна (волна не декоднулась) — берём из тега.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const onMeta = () => {
      if (Number.isFinite(audio.duration)) setDuration(audio.duration);
    };
    audio.addEventListener("loadedmetadata", onMeta);
    return () => audio.removeEventListener("loadedmetadata", onMeta);
  }, []);

  function toggle() {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) {
      audio.pause();
    } else {
      void audio.play();
    }
  }

  function seek(event: React.PointerEvent<HTMLDivElement>) {
    const audio = audioRef.current;
    if (!audio || !duration) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    audio.currentTime = ratio * duration;
    setProgress(ratio);
  }

  const shownDuration = duration ?? 0;
  const playedSeconds = shownDuration * progress;
  // Часть бара под прогрессом рисуем мягко, без резкой границы.
  const bars = peaks ?? Array.from({ length: BAR_COUNT }, (_, i) => 0.25 + 0.5 * Math.abs(Math.sin(i * 1.7)));

  return (
    <div className="flex min-w-[13rem] items-center gap-2.5 py-0.5">
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setProgress(0);
        }}
        onTimeUpdate={(e) => {
          const audio = e.currentTarget;
          if (Number.isFinite(audio.duration) && audio.duration > 0) {
            setProgress(audio.currentTime / audio.duration);
          }
        }}
        className="hidden"
      />
      <button
        type="button"
        aria-label={playing ? "Пауза" : "Слушать"}
        onClick={toggle}
        className={`press flex size-9 shrink-0 items-center justify-center rounded-full ${
          own ? "bg-white/25 text-white" : "bg-btn text-white"
        }`}
      >
        {playing ? (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <rect x="6" y="4" width="4" height="16" rx="1.2" />
            <rect x="14" y="4" width="4" height="16" rx="1.2" />
          </svg>
        ) : (
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <path d="M8 5.5v13l11-6.5z" />
          </svg>
        )}
      </button>

      <div
        role="slider"
        aria-label="Позиция в голосовом сообщении"
        aria-valuemin={0}
        aria-valuemax={Math.round(shownDuration)}
        aria-valuenow={Math.round(playedSeconds)}
        tabIndex={0}
        onPointerDown={seek}
        className="flex h-8 flex-1 cursor-pointer items-center gap-[2px]"
      >
        {bars.map((height, i) => {
          const played = i / bars.length <= progress;
          return (
            <span
              key={i}
              style={{ height: `${Math.round(height * 100)}%` }}
              className={`w-[3px] shrink-0 rounded-full transition-colors ${
                own
                  ? played
                    ? "bg-white"
                    : "bg-white/45"
                  : played
                    ? "bg-blue"
                    : "bg-ink/25"
              }`}
            />
          );
        })}
      </div>

      <span
        className={`w-9 shrink-0 text-right text-[0.72rem] tabular-nums ${
          own ? "text-white/80" : "text-ink-muted"
        }`}
      >
        {formatDuration(shownDuration || 0)}
      </span>
    </div>
  );
}
