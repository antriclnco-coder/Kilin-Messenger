/*
  Иллюстрации пустых состояний — тем же скруглённым контуром, что иконки,
  только крупнее. Основной штрих — приглушённый цвет текста, акцент —
  фирменный синий. Сетка 120×96, линия 2.
*/

import type { ReactNode } from "react";

function Illustration({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <svg
      width="120"
      height="96"
      viewBox="0 0 120 96"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={`illustration text-ink-muted ${className ?? ""}`}
    >
      {children}
    </svg>
  );
}

// Нет ни одного чата: два пузыря переписки, в дальнем — «печатает».
export function EmptyChatsIllustration({ className }: { className?: string }) {
  return (
    <Illustration className={className}>
      <path
        d="M22 22h46a10 10 0 0 1 10 10v18a10 10 0 0 1-10 10H40l-11 9v-9h-7a10 10 0 0 1-10-10V32a10 10 0 0 1 10-10z"
        opacity="0.55"
      />
      <path d="M30 41h.01M41 41h.01M52 41h.01" strokeWidth="4" opacity="0.55" />
      <path
        d="M58 44h40a10 10 0 0 1 10 10v14a10 10 0 0 1-10 10h-5v8l-10-8H58a10 10 0 0 1-10-10V54a10 10 0 0 1 10-10z"
        className="illo-accent"
        fill="var(--card)"
      />
      <path d="M60 57h28M60 65h18" className="illo-accent" />
    </Illustration>
  );
}

// Чат не выбран: бумажный самолётик летит по пунктирной траектории.
export function PickChatIllustration({ className }: { className?: string }) {
  return (
    <Illustration className={className}>
      <path d="M14 76c10-4 16-12 26-14s16 6 24 2" strokeDasharray="1 7" opacity="0.6" />
      <path
        d="M66 50 104 18a1.5 1.5 0 0 1 2.4 1.6L92 68a2 2 0 0 1-3.3.8L79 59l-9 9v-12z"
        className="illo-accent"
      />
      <path d="M66 50l-6.5-3.2a1.6 1.6 0 0 1 .2-3L104 18" className="illo-accent" />
      <path d="M79 59 104 18" className="illo-accent" opacity="0.6" />
    </Illustration>
  );
}

// Переписка пуста: пузырь с машущей рукой — «поздоровайтесь».
export function SayHelloIllustration({ className }: { className?: string }) {
  return (
    <Illustration className={className}>
      <path
        d="M34 16h52a12 12 0 0 1 12 12v26a12 12 0 0 1-12 12H62l-14 12V66H34a12 12 0 0 1-12-12V28a12 12 0 0 1 12-12z"
        opacity="0.55"
      />
      <g className="illo-accent illo-wave">
        <path d="M54 52V33a3 3 0 0 1 6 0v12" />
        <path d="M60 44V29a3 3 0 0 1 6 0v15" />
        <path d="M66 44V31a3 3 0 0 1 6 0v14" />
        <path d="M72 45v-9a3 3 0 0 1 6 0v11c0 8-5 13-12 13h-2c-4 0-7-2-9-5l-6-8a3 3 0 0 1 4.6-3.8L54 46" />
      </g>
      <path d="M84 24c3 1 5 3 6 6M86 18c5 1.5 8.5 5 10 10" className="illo-accent" opacity="0.6" />
    </Illustration>
  );
}

// Поиск без результатов: лупа над пустыми строками.
export function NothingFoundIllustration({ className }: { className?: string }) {
  return (
    <Illustration className={className}>
      <path d="M18 30h36M18 42h24M18 54h30M18 66h18" opacity="0.4" />
      <circle cx="74" cy="44" r="18" className="illo-accent" />
      <path d="m87 57 15 15" className="illo-accent" strokeWidth="3" />
      <path d="m68 38 12 12M80 38 68 50" className="illo-accent" opacity="0.7" />
    </Illustration>
  );
}
