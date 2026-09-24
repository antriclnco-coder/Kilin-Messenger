"use client";

/*
  Галочка официального аккаунта — только у «Поддержки».
  Тултип «Официальный аккаунт» показывается на hover и при фокусе.
*/

export function VerifiedBadge({ size = 14 }: { size?: number }) {
  return (
    <span
      tabIndex={0}
      aria-label="Официальный аккаунт"
      className="group relative inline-flex shrink-0 cursor-help items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-blue"
    >
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="block text-blue">
        <circle cx="12" cy="12" r="11" fill="currentColor" />
        <path
          d="M7.2 12.3l3 3 6-6"
          fill="none"
          stroke="#fff"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span
        role="tooltip"
        className="pointer-events-none absolute left-1/2 top-full z-50 mt-1.5 -translate-x-1/2 whitespace-nowrap rounded-[8px] bg-btn px-2.5 py-1 text-[0.72rem] font-medium text-white opacity-0 shadow-lg transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100"
      >
        Официальный аккаунт
      </span>
    </span>
  );
}
