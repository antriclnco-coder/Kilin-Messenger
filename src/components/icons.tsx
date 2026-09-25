/*
  Иконки Kilin — единый набор в скруглённом контурном стиле.

  Сетка 24×24, линия 1.75, скруглённые концы и стыки, углы фигур — с
  радиусом не меньше 2. Цвет берётся из currentColor, размер — из size.
  Иконка по умолчанию декоративная (aria-hidden): подпись несёт кнопка.
  Если иконка — единственный носитель смысла, передайте label.
*/

import type { ReactNode, SVGProps } from "react";

type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & {
  size?: number;
  label?: string;
  strokeWidth?: number;
};

function Icon({
  size = 20,
  label,
  strokeWidth = 1.75,
  children,
  ...rest
}: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
      {...rest}
    >
      {label && <title>{label}</title>}
      {children}
    </svg>
  );
}

/* ----- Навигация ----- */

export function ArrowLeftIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M19 12H5.5" />
      <path d="M11 5.5 4.5 12l6.5 6.5" />
    </Icon>
  );
}

export function ArrowDownIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 5v13.5" />
      <path d="M5.5 13 12 19.5l6.5-6.5" />
    </Icon>
  );
}

export function SendIcon(props: IconProps) {
  // Стрелка вверх: «отправить» в круглой кнопке.
  return (
    <Icon {...props}>
      <path d="M12 19.5V5.5" />
      <path d="M5.5 11.5 12 5l6.5 6.5" />
    </Icon>
  );
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m6.5 9.5 5.5 5.5 5.5-5.5" />
    </Icon>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    </Icon>
  );
}

export function MoreIcon(props: IconProps) {
  // Три точки — отрезки нулевой длины с круглыми концами.
  return (
    <Icon strokeWidth={2.6} {...props}>
      <path d="M5.5 12h.01M12 12h.01M18.5 12h.01" />
    </Icon>
  );
}

/* ----- Действия ----- */

export function ComposeIcon(props: IconProps) {
  // Карандаш над листом со скруглёнными углами — «новый чат».
  return (
    <Icon {...props}>
      <path d="M11 4.5H7.5a3 3 0 0 0-3 3v9a3 3 0 0 0 3 3h9a3 3 0 0 0 3-3V13" />
      <path d="M17.6 3.9a1.9 1.9 0 0 1 2.7 2.7l-7.1 7.1-3.4.8.8-3.4z" />
    </Icon>
  );
}

export function SearchIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </Icon>
  );
}

export function PaperclipIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m19.5 11.5-7.4 7.4a5 5 0 0 1-7.1-7.1l7.8-7.8a3.3 3.3 0 0 1 4.7 4.7l-7.6 7.6a1.7 1.7 0 0 1-2.4-2.4l6.9-6.9" />
    </Icon>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4.5 7h15" />
      <path d="M9.5 7V5.5a1.5 1.5 0 0 1 1.5-1.5h2a1.5 1.5 0 0 1 1.5 1.5V7" />
      <path d="M6.5 7l.8 11.1a2 2 0 0 0 2 1.9h5.4a2 2 0 0 0 2-1.9L17.5 7" />
      <path d="M10.25 11v5M13.75 11v5" />
    </Icon>
  );
}

export function ReplyIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9.5 6 4.5 11l5 5" />
      <path d="M4.5 11h9a6 6 0 0 1 6 6v1" />
    </Icon>
  );
}

export function ForwardIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m14.5 6 5 5-5 5" />
      <path d="M19.5 11h-9a6 6 0 0 0-6 6v1" />
    </Icon>
  );
}

export function CopyIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2.5" />
      <path d="M15.5 8.5V7a2.5 2.5 0 0 0-2.5-2.5H7A2.5 2.5 0 0 0 4.5 7v6A2.5 2.5 0 0 0 7 15.5h1.5" />
    </Icon>
  );
}

export function EditIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M15.6 5.4a2.1 2.1 0 0 1 3 3L8.3 18.7l-4 1 1-4z" />
      <path d="m13.8 7.2 3 3" />
    </Icon>
  );
}

export function ShareIcon(props: IconProps) {
  // Как «Поделиться» в Safari: стрелка из открытой коробки.
  return (
    <Icon {...props}>
      <path d="M12 14.5V3.5" />
      <path d="M8 7.25 12 3.5l4 3.75" />
      <path d="M8.5 10H7a2.5 2.5 0 0 0-2.5 2.5v5A2.5 2.5 0 0 0 7 20h10a2.5 2.5 0 0 0 2.5-2.5v-5A2.5 2.5 0 0 0 17 10h-1.5" />
    </Icon>
  );
}

export function PlusSquareIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="4" y="4" width="16" height="16" rx="4.5" />
      <path d="M12 8.5v7M8.5 12h7" />
    </Icon>
  );
}

/* ----- Уведомления и звонки ----- */

const BELL_BODY =
  "M6 16.5V11a6 6 0 0 1 12 0v5.5l1.2 1.3a.7.7 0 0 1-.5 1.2H5.3a.7.7 0 0 1-.5-1.2z";

export function BellIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d={BELL_BODY} />
      <path d="M10 21.25a2.3 2.3 0 0 0 4 0" />
    </Icon>
  );
}

export function BellOffIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8.6 5.9A6 6 0 0 1 18 11v4" />
      <path d="M6 10.5v6l-1.2 1.3a.7.7 0 0 0 .5 1.2H16" />
      <path d="M10 21.25a2.3 2.3 0 0 0 4 0" />
      <path d="M3.5 3.5l17 17" />
    </Icon>
  );
}

const HANDSET =
  "M8.4 4.2 9.8 7.6a1.5 1.5 0 0 1-.4 1.7L8 10.5a11 11 0 0 0 5.5 5.5l1.2-1.4a1.5 1.5 0 0 1 1.7-.4l3.4 1.4a1.5 1.5 0 0 1 .9 1.6l-.3 1.7a2.2 2.2 0 0 1-2.3 1.8C10.5 20.2 3.8 13.5 3.3 5.9A2.2 2.2 0 0 1 5.1 3.6l1.7-.3a1.5 1.5 0 0 1 1.6.9z";

export function PhoneIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d={HANDSET} />
    </Icon>
  );
}

export function PhoneEndIcon(props: IconProps) {
  // Та же трубка, положенная набок.
  return (
    <Icon {...props}>
      <path d={HANDSET} transform="rotate(135 12 12)" />
    </Icon>
  );
}

export function MicIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="9" y="3.5" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0" />
      <path d="M12 17.5v3" />
    </Icon>
  );
}

export function MicOffIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M15 10V6.5a3 3 0 0 0-5.8-1.1" />
      <path d="M9 9.5v2a3 3 0 0 0 4.8 2.4" />
      <path d="M5.5 11a6.5 6.5 0 0 0 10.6 5" />
      <path d="M18.5 11a6.4 6.4 0 0 1-.4 2.3" />
      <path d="M12 17.5v3" />
      <path d="M3.5 3.5l17 17" />
    </Icon>
  );
}

export function LockIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="4.5" y="10.5" width="15" height="10" rx="3" />
      <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
      <path d="M12 14.5v2" />
    </Icon>
  );
}

export function BookmarkIcon(props: IconProps) {
  // «Избранное»: сохранить сообщение себе.
  return (
    <Icon {...props}>
      <path d="M7.5 3.75h9a2 2 0 0 1 2 2v14.5L12 16.25 5.5 20.25V5.75a2 2 0 0 1 2-2Z" />
    </Icon>
  );
}

export function PinIcon(props: IconProps) {
  // Закреплённое сообщение или чат: канцелярская кнопка.
  return (
    <Icon {...props}>
      <path d="M9.25 3.75h5.5l-.75 5.5 3.25 3.25v1.25H6.75V12.5L10 9.25l-.75-5.5Z" />
      <path d="M12 13.75v6.5" />
    </Icon>
  );
}

export function ClockIcon(props: IconProps) {
  // Отложенная отправка.
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </Icon>
  );
}

export function FolderIcon(props: IconProps) {
  // Папки чатов.
  return (
    <Icon {...props}>
      <path d="M3.75 7.25a2 2 0 0 1 2-2h3.6l2 2.25h6.9a2 2 0 0 1 2 2v7.75a2 2 0 0 1-2 2H5.75a2 2 0 0 1-2-2v-10Z" />
    </Icon>
  );
}

export function TextLinesIcon(props: IconProps) {
  // Расшифровка голосового в текст.
  return (
    <Icon {...props}>
      <path d="M5 7h14" />
      <path d="M5 12h14" />
      <path d="M5 17h8.5" />
    </Icon>
  );
}

export function ShieldIcon(props: IconProps) {
  // Памятка о безопасности: пишет незнакомый человек.
  return (
    <Icon {...props}>
      <path d="M12 3.5 5 6.25v5.5c0 4.1 2.9 7.4 7 8.75 4.1-1.35 7-4.65 7-8.75v-5.5L12 3.5Z" />
      <path d="M12 8.5v4" />
      <path d="M12 15.75h.01" strokeWidth={2.4} />
    </Icon>
  );
}

/* ----- Люди и профиль ----- */

export function UserIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="8" r="3.75" />
      <path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
    </Icon>
  );
}

export function UserPlusIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="10" cy="8" r="3.75" />
      <path d="M2.5 20a7.5 7.5 0 0 1 12.2-5.8" />
      <path d="M19 14v6M16 17h6" />
    </Icon>
  );
}

// Записная книжка — раздел «Контакты».
export function ContactsIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="5" y="3" width="14.5" height="18" rx="2.5" />
      <circle cx="12.25" cy="10" r="2.5" />
      <path d="M8.5 17a3.9 3.9 0 0 1 7.5 0M3 7.5h2.5M3 12h2.5M3 16.5h2.5" />
    </Icon>
  );
}

export function UsersIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="9" cy="8.5" r="3.5" />
      <path d="M2.5 19.5a6.5 6.5 0 0 1 13 0" />
      <path d="M15.5 5.2a3.5 3.5 0 0 1 0 6.6" />
      <path d="M18.5 14a6.5 6.5 0 0 1 3 5.5" />
    </Icon>
  );
}

export function SettingsIcon(props: IconProps) {
  // Шестерёнка из мягких зубцов, без острых углов.
  return (
    <Icon {...props}>
      <path d="M10.3 3.9a1.8 1.8 0 0 1 3.4 0l.3.9a1.8 1.8 0 0 0 2.5 1l.8-.4a1.8 1.8 0 0 1 2.4 2.4l-.4.8a1.8 1.8 0 0 0 1 2.5l.9.3a1.8 1.8 0 0 1 0 3.4l-.9.3a1.8 1.8 0 0 0-1 2.5l.4.8a1.8 1.8 0 0 1-2.4 2.4l-.8-.4a1.8 1.8 0 0 0-2.5 1l-.3.9a1.8 1.8 0 0 1-3.4 0l-.3-.9a1.8 1.8 0 0 0-2.5-1l-.8.4a1.8 1.8 0 0 1-2.4-2.4l.4-.8a1.8 1.8 0 0 0-1-2.5l-.9-.3a1.8 1.8 0 0 1 0-3.4l.9-.3a1.8 1.8 0 0 0 1-2.5l-.4-.8a1.8 1.8 0 0 1 2.4-2.4l.8.4a1.8 1.8 0 0 0 2.5-1z" />
      <circle cx="12" cy="12" r="3" />
    </Icon>
  );
}

export function LogoutIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M14 4.5H7.5a3 3 0 0 0-3 3v9a3 3 0 0 0 3 3H14" />
      <path d="M10 12h10" />
      <path d="m16.5 8.5 3.5 3.5-3.5 3.5" />
    </Icon>
  );
}

export function EyeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.8 12.6a1.3 1.3 0 0 1 0-1.2C4.6 7.9 8 5.5 12 5.5s7.4 2.4 9.2 5.9a1.3 1.3 0 0 1 0 1.2c-1.8 3.5-5.2 5.9-9.2 5.9s-7.4-2.4-9.2-5.9z" />
      <circle cx="12" cy="12" r="3" />
    </Icon>
  );
}

export function EyeOffIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9.9 5.8A9.6 9.6 0 0 1 12 5.5c4 0 7.4 2.4 9.2 5.9a1.3 1.3 0 0 1 0 1.2 11 11 0 0 1-2 2.7" />
      <path d="M6.6 7.2a11 11 0 0 0-3.8 4.2 1.3 1.3 0 0 0 0 1.2c1.8 3.5 5.2 5.9 9.2 5.9a9.4 9.4 0 0 0 5.1-1.5" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
      <path d="M3.5 3.5l17 17" />
    </Icon>
  );
}

/* ----- Тема ----- */

export function SunIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.75v1.5M12 19.75v1.5M2.75 12h1.5M19.75 12h1.5M5.5 5.5l1.05 1.05M17.45 17.45l1.05 1.05M5.5 18.5l1.05-1.05M17.45 6.55l1.05-1.05" />
    </Icon>
  );
}

export function MoonIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M19.8 14.6A8 8 0 0 1 9.4 4.2a8 8 0 1 0 10.4 10.4z" />
    </Icon>
  );
}

export function AutoThemeIcon(props: IconProps) {
  // Экран, наполовину тёмный: тема как в системе.
  return (
    <Icon {...props}>
      <rect x="3.5" y="4.5" width="17" height="12" rx="3" />
      <path d="M12 4.5v12" />
      <path d="M12 4.5h5.5a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H12z" fill="currentColor" stroke="none" opacity="0.35" />
      <path d="M9 20.5h6" />
    </Icon>
  );
}

/* ----- Вложения ----- */

export function PhotoIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3.5" />
      <circle cx="9" cy="9.5" r="1.5" />
      <path d="m4 17 4.6-4.4a1.5 1.5 0 0 1 2 0L17 18.8" />
      <path d="m13.5 15.5 1.6-1.5a1.5 1.5 0 0 1 2 0l3.3 3" />
    </Icon>
  );
}

export function VideoIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3" y="6" width="13" height="12" rx="3.5" />
      <path d="m16 10.5 3.9-2.3a.7.7 0 0 1 1.1.6v6.4a.7.7 0 0 1-1.1.6L16 13.5" />
    </Icon>
  );
}

export function VoiceIcon(props: IconProps) {
  // Звуковая волна — голосовое сообщение в превью.
  return (
    <Icon {...props}>
      <path d="M4 10.5v3M8 7.5v9M12 4.5v15M16 8.5v7M20 10.5v3" />
    </Icon>
  );
}

/* ----- Плеер ----- */

export function PlayIcon(props: IconProps) {
  // Треугольник со скруглёнными вершинами; залит, чтобы читался в 14px.
  return (
    <Icon {...props}>
      <path d="M8 6.2v11.6a1 1 0 0 0 1.5.9l9.3-5.8a1 1 0 0 0 0-1.8L9.5 5.3A1 1 0 0 0 8 6.2z" fill="currentColor" />
    </Icon>
  );
}

export function PauseIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="6.5" y="5" width="3.5" height="14" rx="1.5" fill="currentColor" />
      <rect x="14" y="5" width="3.5" height="14" rx="1.5" fill="currentColor" />
    </Icon>
  );
}

/* ----- Статусы ----- */

export function CheckIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </Icon>
  );
}

export function AlertIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.75v5" />
      <path d="M12 16.25h.01" strokeWidth={2.4} />
    </Icon>
  );
}

export function SignalIcon({ level, ...props }: IconProps & { level: 1 | 2 | 3 }) {
  // Качество связи: три столбика, неактивные — бледнее.
  const bars = ["M6 18v-2", "M12 18v-6", "M18 18V8"];
  return (
    <Icon strokeWidth={2.5} {...props}>
      {bars.map((d, i) => (
        <path key={d} d={d} opacity={i < level ? 1 : 0.3} />
      ))}
    </Icon>
  );
}

/*
  Статус своего сообщения в пузыре:
  sending — часики со стрелкой (ещё в пути),
  sent    — одна галочка (сервер принял),
  read    — две галочки (собеседник прочитал), вторая слегка приподнята.
  Галочки нарисованы в своей сетке 18×12 — у времени в пузыре мелкий кегль.
*/
export type MessageStatus = "sending" | "sent" | "read";

const STATUS_LABELS: Record<MessageStatus, string> = {
  sending: "Отправляется",
  sent: "Отправлено",
  read: "Прочитано",
};

export function MessageStatusIcon({
  status,
  className,
}: {
  status: MessageStatus;
  className?: string;
}) {
  const common = {
    fill: "none",
    stroke: "currentColor",
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    role: "img",
    "aria-label": STATUS_LABELS[status],
    className: `msg-status msg-status-${status} ${className ?? ""}`,
  };

  if (status === "sending") {
    return (
      <svg width="13" height="13" viewBox="0 0 16 16" strokeWidth={1.5} {...common}>
        <circle cx="8" cy="8" r="6" />
        <path className="msg-status-hand" d="M8 4.75V8l2.2 1.4" />
      </svg>
    );
  }
  return (
    <svg width="18" height="12" viewBox="0 0 18 12" strokeWidth={1.6} {...common}>
      <path className="msg-status-check" d="M1.5 6.5 4.6 9.6 10.4 2.6" />
      {status === "read" && <path className="msg-status-check2" d="M8.3 9.1l.5.5 5.8-7" />}
    </svg>
  );
}

/* ----- Значки ----- */

export function VerifiedIcon({ size = 16, className }: { size?: number; className?: string }) {
  // Розетка из восьми мягких лепестков с галочкой — контур, не заливка.
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={className}
    >
      <path
        d="M10.2 2.9a2.6 2.6 0 0 1 3.6 0l.9.8a2.6 2.6 0 0 0 1.8.7h1.2a2.6 2.6 0 0 1 2.6 2.6v1.2c0 .7.3 1.3.7 1.8l.8.9a2.6 2.6 0 0 1 0 3.6l-.8.9a2.6 2.6 0 0 0-.7 1.8v1.2a2.6 2.6 0 0 1-2.6 2.6h-1.2a2.6 2.6 0 0 0-1.8.7l-.9.8a2.6 2.6 0 0 1-3.6 0l-.9-.8a2.6 2.6 0 0 0-1.8-.7H6.3a2.6 2.6 0 0 1-2.6-2.6v-1.2c0-.7-.3-1.3-.7-1.8l-.8-.9a2.6 2.6 0 0 1 0-3.6l.8-.9c.4-.5.7-1.1.7-1.8V7a2.6 2.6 0 0 1 2.6-2.6h1.2c.7 0 1.3-.3 1.8-.7z"
        fill="currentColor"
        fillOpacity="0.14"
        strokeWidth={1.75}
      />
      <path d="m8.4 12.2 2.4 2.4 4.8-5" strokeWidth={2} />
    </svg>
  );
}
