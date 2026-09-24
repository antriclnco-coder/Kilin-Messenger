"use client";

import { avatarBackground } from "@/lib/palette";

type AvatarProps = {
  username: string;
  avatar?: string | null;
  emoji?: string | null;
  color?: string | null;
  gradient?: number | null;
  size?: number;
  className?: string;
};

// Аватар: фото → смайлик → инициалы. Фон — градиент или цвет из палитры.
export function Avatar({
  username,
  avatar = null,
  emoji = null,
  color = null,
  gradient = null,
  size = 40,
  className = "",
}: AvatarProps) {
  const style = {
    width: size,
    height: size,
    fontSize: Math.round(size * (emoji ? 0.52 : 0.4)),
    background: avatarBackground(color, gradient) ?? undefined,
  };

  if (avatar) {
    return (
      // Аватарки — локальные data-URL из профиля, next/image здесь не нужен.
      /* eslint-disable-next-line @next/next/no-img-element */
      <img
        src={avatar}
        alt={username}
        style={{ width: size, height: size }}
        className={`shrink-0 rounded-full object-cover ${className}`}
      />
    );
  }

  if (emoji) {
    return (
      <div
        style={style}
        className={`flex shrink-0 items-center justify-center rounded-full leading-none ${className}`}
        aria-label={username}
      >
        {emoji}
      </div>
    );
  }

  return (
    <div
      style={style}
      className={`flex shrink-0 items-center justify-center rounded-full font-medium ${
        style.background ? "text-white" : "bg-ink/10 text-ink"
      } ${className}`}
      aria-label={username}
    >
      {username[0]?.toUpperCase() ?? "?"}
    </div>
  );
}
