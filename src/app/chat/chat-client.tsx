"use client";

import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { Markdown } from "./markdown";
import { Avatar } from "@/components/avatar";
import { IOSNotifications, type NotifItem } from "@/components/ios-notification";
import { ProfilePopup } from "@/components/profile-popup";
import { GroupInfoPopup } from "@/components/group-info";
import { SettingsPopup } from "@/components/settings-popup";
import { ContactsPopup } from "@/components/contacts-popup";
import { VoiceMessage } from "@/components/voice-message";
import { VerifiedBadge } from "@/components/verified";
import {
  AlertIcon,
  ArrowDownIcon,
  ArrowLeftIcon,
  BellIcon,
  BellOffIcon,
  BookmarkIcon,
  CheckIcon,
  ClockIcon,
  CloseIcon,
  ComposeIcon,
  CopyIcon,
  EditIcon,
  FolderIcon,
  ForwardIcon,
  LogoutIcon,
  MessageStatusIcon,
  MicIcon,
  MoreIcon,
  PaperclipIcon,
  PhoneIcon,
  PhotoIcon,
  PinIcon,
  ReplyIcon,
  SearchIcon,
  SendIcon,
  SettingsIcon,
  ContactsIcon,
  ShieldIcon,
  TextLinesIcon,
  TrashIcon,
  UserIcon,
  UsersIcon,
  VideoIcon,
  VoiceIcon,
} from "@/components/icons";
import {
  EmptyChatsIllustration,
  NothingFoundIllustration,
  PickChatIllustration,
  SayHelloIllustration,
} from "@/components/illustrations";
import { playCallTone, playChime, primeAudio, vibrate } from "@/lib/notify";
import { subscribeToPush } from "@/lib/push-client";
import {
  createCallSession,
  loadIceServers,
  pollSignal,
  sendSignal,
  type CallPhase,
  type CallQuality,
  type CallSession,
  type CallSignal,
  type Sdp,
} from "@/lib/call-client";
import { CallOverlay } from "@/components/call-overlay";
import { displayName, isSupportUsername } from "@/lib/support";
import { normalizeUsernameQuery, PersonRow, useUserSearch } from "./user-search";
import { useRealtime } from "@/lib/realtime-client";
import { clearOutbox, newClientId, readOutbox, writeOutbox, type OutboxItem } from "@/lib/outbox";
import { formatSendAt, SchedulePicker } from "@/components/schedule-picker";
import { FolderEditor, type ChatFolder } from "@/components/folder-editor";
import { AlbumGrid, AttachmentThumb, isVisualMedia, MediaLightbox } from "./album";

const MAX_MESSAGE_LENGTH = 1000;
const COUNTER_THRESHOLD = 800;
// Клиент продлевает метку «печатаю» не чаще этого интервала (метка живёт 5с).
const TYPING_PING_MS = 2500;

export type Me = {
  username: string;
  fullName: string | null;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
};

type ChatSummary = {
  id: string;
  kind: "dm" | "group" | "saved";
  name: string;
  fullName?: string | null; // «Имя Фамилия» собеседника в личном чате
  online: boolean;
  lastSeenAt: number | null;
  avatar: string | null;
  emoji: string | null;
  color: string | null;
  gradient: number | null;
  membersCount: number;
  muted: boolean;
  typing: string[];
  lastMessage: {
    text: string;
    timestamp: number;
    isOwn: boolean;
    read: boolean;
    attachment: Attachment["kind"] | null;
  } | null;
  unread: number;
  stranger: boolean;
  memberSince: number | null;
  pinned?: boolean;
};

// Закреплённое сообщение — для плашки над лентой.
type PinnedMessage = {
  id: string;
  text: string;
  sender: string;
  attachment: Attachment["kind"] | null;
  timestamp: number;
};

// Своё отложенное сообщение в открытом чате.
type ScheduledMessage = {
  id: string;
  text: string;
  sendAt: number;
  attachment: Attachment["kind"] | null;
  replyTo: string | null;
};

// Совпадение поиска по всей истории чата (сервер).
type SearchHit = {
  id: string;
  text: string;
  sender: string;
  isOwn: boolean;
  timestamp: number;
  attachment: Attachment["kind"] | null;
};

// Быстрые фильтры над списком чатов; своя папка — "folder:<id>".
type ChatFilter = "all" | "unread" | "dm" | "group" | `folder:${string}`;

type ChatMessage = {
  id: string;
  text: string;
  timestamp: number;
  sender: string;
  senderAvatar: string | null;
  senderEmoji: string | null;
  senderColor: string | null;
  senderGradient: number | null;
  isOwn: boolean;
  read: boolean;
  reactions: { emoji: string; count: number; mine: boolean }[];
  reply: { id: string; sender: string; text: string; attachment: Attachment["kind"] | null } | null;
  attachment: AttachmentView | null;
  edited: boolean;
  forwardedFrom: string | null;
  transcript?: string | null; // расшифровка голосового (делает iOS-приложение)
  // Общий у фото/видео, отправленных одним альбомом: подряд идущие — одна сетка.
  albumId?: string | null;
  // Ещё летит на сервер: показываем сразу, с часиками вместо галочки.
  pending?: boolean;
};

// Сообщение в ленте; у первого фото альбома — все фото альбома по порядку.
type ShownMessage = ChatMessage & { album?: ChatMessage[] };

// Сколько фото и видео можно отправить одним альбомом.
const MAX_ALBUM = 10;

// Тот же набор, что на сервере (allowlist в chat-store).
const QUICK_EMOJI = ["👍", "❤️", "😂", "😮", "😢", "🔥", "🎉"];

// Исходящее вложение (ещё не отправлено) — с данными целиком.
type Attachment = { kind: "image" | "video" | "audio"; dataUrl: string; name: string };
// Вложение в ленте: файл по url, браузер кэширует его сам.
type AttachmentView = { kind: Attachment["kind"]; name: string; url: string };

function attachmentLabel(kind: Attachment["kind"] | null | undefined): string {
  if (kind === "video") return "Видео";
  if (kind === "audio") return "Голосовое сообщение";
  return kind ? "Фото" : "";
}

// Иконка вида вложения — в превью чата и в цитате ответа.
function AttachmentKindIcon({
  kind,
  size = 15,
  className = "",
}: {
  kind: Attachment["kind"];
  size?: number;
  className?: string;
}) {
  const Kind = kind === "video" ? VideoIcon : kind === "audio" ? VoiceIcon : PhotoIcon;
  return <Kind size={size} className={`shrink-0 ${className}`} />;
}

const MAX_IMAGE_DATAURL = 1_500_000; // лимит data-URL фото (согласован с сервером)
const MAX_VIDEO_FILE = 4 * 1024 * 1024; // файл видео до 4 МБ
const MAX_AUDIO_DATAURL = 1_500_000; // лимит data-URL голосового (согласован с сервером)
const MAX_RECORD_SECONDS = 120; // автоотправка на этой отметке

// Safari пишет в mp4/aac, Chromium — в webm/opus; берём что умеет браузер.
// Safari может врать в isTypeSupported и кидать NotSupportedError на конструкторе,
// поэтому попытка с mime завёрнута в try — финальный фолбэк это конструктор без опций.
function createAudioRecorder(stream: MediaStream): MediaRecorder {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("no MediaRecorder");
  }
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/aac"];
  for (const type of candidates) {
    try {
      if (typeof MediaRecorder.isTypeSupported === "function" && !MediaRecorder.isTypeSupported(type)) continue;
      return new MediaRecorder(stream, { mimeType: type });
    } catch {
      // Safari: isTypeSupported сказал «да», конструктор — «нет». Пробуем следующий.
    }
  }
  // Последний шанс: дефолтный кодек браузера (Safari отдаст mp4/aac).
  return new MediaRecorder(stream);
}

// Микрофон в standalone-PWA (после «На экран Домой») iOS выдаёт только с 14.3,
// а по http (открыли по IP в локальной сети) — нигде. Различаем эти случаи,
// чтобы подсказать пользователю выход, а не «браузер не умеет».
function micUnavailableReason(): string {
  if (typeof navigator !== "undefined" && !window.isSecureContext) {
    return "Микрофону нужен HTTPS — откройте Kilin по защищённому адресу";
  }
  const standalone =
    window.matchMedia?.("(display-mode: standalone)")?.matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true;
  if (standalone) {
    return "iOS не даёт микрофон на этом экране — откройте Kilin в Safari";
  }
  return "Браузер не умеет записывать звук — обновите iOS или браузер";
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("read failed"));
    reader.readAsDataURL(blob);
  });
}

// Таймер записи: просто минуты:секунды, без часовых поясов.
function formatRecordTime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

// Сколько календарных дней назад: вчерашние 23:00 в 01:00 — это «вчера»,
// а не «сегодня», как было при делении разницы на 24 часа.
function calendarDaysAgo(ts: number): number {
  const day = new Date(ts);
  day.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  // round, а не floor: сутки с переводом часов длятся 23 или 25 часов.
  return Math.round((today.getTime() - day.getTime()) / (1000 * 60 * 60 * 24));
}

function formatMessageTime(ts: number): string {
  const date = new Date(ts);
  const diffDays = calendarDaysAgo(ts);

  if (diffDays === 0) {
    return formatTime(ts);
  } else if (diffDays === 1) {
    return `Вчера ${formatTime(ts)}`;
  } else {
    return date.toLocaleDateString("ru-RU", { day: "numeric", month: "short" });
  }
}

function getDateSeparator(ts: number): string {
  const date = new Date(ts);
  const diffDays = calendarDaysAgo(ts);

  if (diffDays === 0) return "Сегодня";
  if (diffDays === 1) return "Вчера";
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString("ru-RU", {
    day: "numeric",
    month: "long",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

// Время у последнего сообщения в списке чатов, как в Telegram:
// сегодня — часы, вчера — «вчера», на неделе — день недели, дальше — дата.
function formatListTime(ts: number): string {
  const days = calendarDaysAgo(ts);
  const date = new Date(ts);
  if (days === 0) return formatTime(ts);
  if (days === 1) return "вчера";
  if (days < 7) return date.toLocaleDateString("ru-RU", { weekday: "short" });
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    ...(sameYear ? {} : { year: "2-digit" }),
  });
}

// «Аня печатает…», «Аня и Боря печатают…», «3 печатают…»
function typingLabel(names: string[]): string {
  if (names.length === 1) return `${displayName(names[0])} печатает…`;
  if (names.length === 2) return `${displayName(names[0])} и ${displayName(names[1])} печатают…`;
  return `${names.length} печатают…`;
}

// Enter отправляет только с настоящей клавиатурой. На телефоне Enter —
// перенос строки (Shift там нет), отправка — кнопкой.
function enterSends(e: React.KeyboardEvent): boolean {
  if (e.key !== "Enter" || e.shiftKey) return false;
  // Набор через IME (китайский, японский, часть Android-клавиатур): Enter
  // подтверждает слово, а не отправляет недописанный текст.
  if (e.nativeEvent.isComposing || e.keyCode === 229) return false;
  return !window.matchMedia("(pointer: coarse)").matches;
}

// Счётчик непрочитанных не вылезает из бейджа.
function unreadLabel(count: number): string {
  return count > 99 ? "99+" : String(count);
}

// «Был(а) в сети» — время показываем в часовом поясе устройства зрителя.
function formatLastSeen(ts: number | null): string {
  if (!ts) return "не в сети";
  const date = new Date(ts);
  const now = new Date();
  const time = date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
  const sameDay = date.toDateString() === now.toDateString();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);

  if (sameDay) return `был(а) в сети в ${time}`;
  if (date.toDateString() === yesterday.toDateString()) {
    return `был(а) в сети вчера в ${time}`;
  }
  return `был(а) в сети ${date.toLocaleDateString("ru-RU", { day: "numeric", month: "short" })}`;
}

// Давно ли человек в Kilin — в памятке о незнакомом собеседнике.
// Свежий аккаунт — частый признак спама, поэтому о нём говорим прямо.
function memberSinceLabel(ts: number | null): string | null {
  if (!ts) return null;
  const days = calendarDaysAgo(ts);
  if (days === 0) return "Аккаунт создан сегодня";
  if (days === 1) return "Аккаунт создан вчера";
  if (days < 7) return "Аккаунт создан на этой неделе";
  // Месяц в родительном падеже («с сентября») даёт только формат с днём.
  const parts = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric" })
    .formatToParts(new Date(ts));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `В Kilin с ${part("month")} ${part("year")}`;
}

// Памятки о незнакомцах, которые уже закрыли, — по id чата, на этом устройстве.
const STRANGER_OK_KEY = "kilin:strangerOk";

function readDismissedStrangers(): Set<string> {
  try {
    const raw = localStorage.getItem(STRANGER_OK_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

// «12 участников / 3 участника / 1 участник» для шапки группы.
function participantsLabel(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod100 >= 12 && mod100 <= 14) return `${count} участников`;
  if (mod10 === 1) return `${count} участник`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} участника`;
  return `${count} участников`;
}

export default function ChatClient({ me }: { me: Me }) {
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [selectedChat, setSelectedChat] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [message, setMessage] = useState("");
  const [query, setQuery] = useState("");
  const [profileOpen, setProfileOpen] = useState(false);
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [dmUsername, setDmUsername] = useState("");
  const [dmError, setDmError] = useState<string | null>(null);
  const [dmBusy, setDmBusy] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  // Черновики по чатам: пишем на каждое изменение поля, читаем при смене чата.
  const draftsRef = useRef(new Map<string, string>());
  // Вложения перед отправкой: одно — обычное сообщение, несколько — альбом.
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Меню открывается и закрывается только здесь: подтверждение удаления
  // сбрасывается вместе с ним, иначе следующее меню открывалось сразу
  // с кнопкой «Удалить» и сообщение удалялось одним нажатием.
  function showMenu(next: React.SetStateAction<string | null>) {
    if (typeof next === "string" && next.startsWith("pending-")) return;
    setMenuFor(next);
    setConfirmDelete(false);
  }
  // Полноэкранный просмотр: фото или видео, у альбома — листание.
  const [lightbox, setLightbox] = useState<{ items: AttachmentView[]; index: number } | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [popupUser, setPopupUser] = useState<string | null>(null);
  const [groupInfoOpen, setGroupInfoOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [typingUsers, setTypingUsers] = useState<string[]>([]);
  const [forwarding, setForwarding] = useState<ChatMessage | null>(null);
  // Поиск внутри открытого чата: по загруженным сообщениям, без сервера.
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState("");
  const [searchHighlight, setSearchHighlight] = useState<string | null>(null);
  // Результаты поиска по всей истории с сервера (с расшифровками голосовых).
  const [serverHits, setServerHits] = useState<{ query: string; hits: SearchHit[] } | null>(null);
  // Закреплённые и свои отложенные сообщения открытого чата.
  const [pinnedMessages, setPinnedMessages] = useState<PinnedMessage[]>([]);
  const [pinnedIndex, setPinnedIndex] = useState(0);
  const [scheduledMessages, setScheduledMessages] = useState<ScheduledMessage[]>([]);
  const [scheduledOpen, setScheduledOpen] = useState(false);
  const [schedulePickerOpen, setSchedulePickerOpen] = useState(false);
  // Папки и быстрые фильтры списка чатов.
  const [folders, setFolders] = useState<ChatFolder[]>([]);
  const [chatFilter, setChatFilter] = useState<ChatFilter>("all");
  const [folderEditor, setFolderEditor] = useState<{ folderId: string | null } | null>(null);
  // Меню чата в списке (правый клик / долгое нажатие): закрепить, в папку.
  const [chatMenu, setChatMenu] = useState<{ chatId: string; left: number; top: number } | null>(null);
  // Меню у точки нажатия, но целиком в окне.
  function openChatMenu(chatId: string, x: number, y: number) {
    const height = 96 + folders.length * 34;
    setChatMenu({
      chatId,
      left: Math.max(8, Math.min(x, window.innerWidth - 248)),
      top: Math.max(8, Math.min(y, window.innerHeight - height - 8)),
    });
  }
  // «Поделиться → Kilin»: что прислали и в какой чат отправить.
  const [sharing, setSharing] = useState<{ text: string; file: File | null } | null>(null);
  // Новый чат: вкладка «личный»/«группа» и поля групповой формы.
  const [newChatTab, setNewChatTab] = useState<"dm" | "group">("dm");
  const [groupTitle, setGroupTitle] = useState("");
  const [groupMembers, setGroupMembers] = useState("");
  // Люди по имени: в строке поиска над чатами и в окне «Новый чат».
  const { people, loading: peopleLoading } = useUserSearch(query);
  const { people: dmSuggestions } = useUserSearch(newChatOpen && newChatTab === "dm" ? dmUsername : "");
  const [dismissedStrangers, setDismissedStrangers] = useState(readDismissedStrangers);
  const [searchError, setSearchError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const atBottomRef = useRef(true);
  // «Длина:id последнего» — по нему понимаем, что пришло новое сообщение.
  const lastMessageKeyRef = useRef("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const dmInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const router = useRouter();

  // ----- Уведомления о новых сообщениях (стиль iOS) -----
  const [notifs, setNotifs] = useState<NotifItem[]>([]);
  const selectedChatRef = useRef<string | null>(null);
  // Отпечатки чатов с прошлого опроса; null = первый заход, просто запоминаем.
  const seenRef = useRef<Map<string, { unread: number; key: string }> | null>(null);

  function lastMessageKey(chat: ChatSummary): string {
    const last = chat.lastMessage;
    return last ? `${last.timestamp}:${last.text}` : "";
  }

  const dismissNotif = useCallback((key: string) => {
    setNotifs((prev) => {
      const target = prev.find((n) => n.key === key);
      if (!target || target.leaving) return prev;
      return prev.map((n) => (n.key === key ? { ...n, leaving: true } : n));
    });
    setTimeout(() => {
      setNotifs((prev) => prev.filter((n) => n.key !== key));
    }, 300);
  }, []);

  const pushNotif = useCallback(
    (item: Omit<NotifItem, "key">) => {
      const key = `${item.chatId}:${Date.now()}`;
      setNotifs((prev) => [{ ...item, key }, ...prev].slice(0, 4));
      playChime();
      vibrate();
      // Таб в фоне — системное уведомление вместо баннера.
      if (document.hidden && "Notification" in window && Notification.permission === "granted") {
        try {
          const native = new Notification(`${item.name} · Kilin`, { body: item.body, tag: item.chatId });
          native.onclick = () => {
            window.focus();
            native.close();
          };
        } catch {
          // Браузер не дал показать — баннер уже отрисован.
        }
      }
      const timer = setTimeout(() => dismissNotif(key), 6000);
      return () => clearTimeout(timer);
    },
    [dismissNotif],
  );

  // Сравниваем список чатов с прошлым опросом: у чата выросло непрочитанное
  // и последнее сообщение не наше — значит, кто-то написал.
  const detectIncoming = useCallback(
    (list: ChatSummary[]) => {
      const seen = seenRef.current;
      if (seen === null) {
        seenRef.current = new Map(
          list.map((c) => [c.id, { unread: c.unread, key: lastMessageKey(c) }]),
        );
        return;
      }
      const next = new Map(seen);
      for (const chat of list) {
        const last = chat.lastMessage;
        const key = lastMessageKey(chat);
        const prev = seen.get(chat.id);
        const incoming =
          !!last && !last.isOwn && chat.unread > (prev?.unread ?? 0) && key !== prev?.key;
        next.set(chat.id, { unread: chat.unread, key });
        // Мьютнутый чат — без баннеров и звука: счётчик продолжает тикать.
        if (!incoming || chat.id === selectedChatRef.current || chat.muted) continue;
        pushNotif({
          chatId: chat.id,
          name: displayName(chat.name, chat.fullName),
          verified: !chat.kind || chat.kind === "dm" ? isSupportUsername(chat.name) : false,
          body: last.text,
          time: formatTime(last.timestamp),
          avatar: chat.avatar,
          emoji: chat.emoji,
          color: chat.color,
          gradient: chat.gradient,
        });
      }
      seenRef.current = next;
    },
    [pushNotif],
  );

  const refreshChats = useCallback(async (): Promise<ChatSummary[] | null> => {
    const response = await fetch("/api/chats");
    if (response.status === 401) {
      router.push("/");
      return null;
    }
    if (!response.ok) return null;
    const data = (await response.json()) as { chats: ChatSummary[]; folders?: ChatFolder[] };
    setChats(data.chats);
    setFolders(data.folders ?? []);
    detectIncoming(data.chats);
    return data.chats;
  }, [router, detectIncoming]);

  // Последний ответ ленты как есть: опрос каждые 2с почти всегда приносит
  // то же самое, и тогда не трогаем состояние — без перерисовки всей ленты.
  const lastMessagesRawRef = useRef("");

  const loadMessages = useCallback(
    async (chatId: string, refreshList: boolean) => {
      // Прочитанным помечаем, только когда вкладка на экране: иначе сообщения
      // «читались» в свёрнутом браузере или на заблокированном телефоне.
      const read = document.visibilityState === "visible" ? "?read=1" : "";
      const response = await fetch(`/api/chats/${chatId}/messages${read}`);
      if (response.status === 401) {
        router.push("/");
        return;
      }
      if (!response.ok) return;
      const raw = await response.text();
      // Пока шёл запрос, пользователь открыл другой чат — ответ уже чужой.
      if (selectedChatRef.current !== chatId) return;
      if (refreshList) void refreshChats();
      if (raw === lastMessagesRawRef.current) return;
      lastMessagesRawRef.current = raw;
      const data = JSON.parse(raw) as {
        messages: ChatMessage[];
        typing?: string[];
        pinned?: PinnedMessage[];
        scheduled?: ScheduledMessage[];
      };
      setMessages(data.messages);
      setTypingUsers(data.typing ?? []);
      setPinnedMessages(data.pinned ?? []);
      setScheduledMessages(data.scheduled ?? []);
    },
    [router, refreshChats],
  );

  // Мгновенные обновления: сервер шлёт сигнал — перечитываем список и
  // открытый чат, заодно досылаем очередь неотправленного.
  const { connected: live, tick: realtimeTick } = useRealtime();
  const realtimeHandlerRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (realtimeTick === 0) return;
    const timer = window.setTimeout(() => realtimeHandlerRef.current(), 0);
    return () => window.clearTimeout(timer);
  }, [realtimeTick]);

  // Первая загрузка: список чатов. На десктопе открываем самый свежий,
  // на мобильном оставляем список, чтобы выбор был осознанным.
  // Явный выбор через «Написать сообщение» на профиле работает везде.
  useEffect(() => {
    void (async () => {
      const loaded = await refreshChats();
      if (!loaded) return;
      const preselect = sessionStorage.getItem("kilin:selectChat");
      if (preselect && loaded.some((c) => c.id === preselect)) {
        openChat(preselect);
        sessionStorage.removeItem("kilin:selectChat");
        return;
      }
      // Чат уже открыт по ссылке или клику по уведомлению — не перебиваем его.
      if (loaded.length > 0 && !selectedChatRef.current) {
        const isDesktop =
          typeof window !== "undefined" && window.innerWidth >= 768;
        // Сверху закреплены «Избранное» и поддержка — открываем самый
        // свежий разговор, а не то, что просто висит первым.
        const latest = [...loaded].sort(
          (a, b) => (b.lastMessage?.timestamp ?? 0) - (a.lastMessage?.timestamp ?? 0),
        )[0];
        if (isDesktop) openChat((latest ?? loaded[0]).id);
      }
    })();
  // openChat трогает только refs и сеттеры — старое замыкание работает верно.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshChats]);

  // Опрос списка чатов — запасной путь: при живом потоке событий редкий,
  // без него (старый прокси, обрыв) — как раньше, раз в 3 секунды.
  useEffect(() => {
    const timer = setInterval(() => void refreshChats(), live ? 30_000 : 3000);
    return () => clearInterval(timer);
  }, [refreshChats, live]);

  // Опрос сообщений открытого чата. В свёрнутой вкладке не опрашиваем вовсе;
  // вернулись — сразу подтягиваем и отмечаем прочитанное.
  useEffect(() => {
    if (!selectedChat) return;
    const initial = setTimeout(() => void loadMessages(selectedChat, true), 0);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void loadMessages(selectedChat, false);
    }, live ? 20_000 : 2000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void loadMessages(selectedChat, true);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [selectedChat, loadMessages, live]);

  // Отправляемые сообщения: видны сразу, до ответа сервера.
  const [pendingMessages, setPendingMessages] = useState<(ChatMessage & { chatId: string })[]>([]);

  // Автоскролл вниз при новых сообщениях — только если пользователь и так внизу.
  const currentMessages = useMemo(() => {
    const pending = pendingMessages.filter((m) => m.chatId === selectedChat);
    return pending.length > 0 ? [...messages, ...pending] : messages;
  }, [messages, pendingMessages, selectedChat]);

  // ----- Сворачивание чата: Esc на десктопе, свайп вправо на мобильном -----
  // Свайп двигает <main> напрямую через style, без состояния: раньше каждое
  // движение пальца перерисовывало весь экран со всеми сообщениями.
  const mainRef = useRef<HTMLElement>(null);
  const swipeRef = useRef<{ x: number; y: number; dx: number; mode: "undecided" | "swipe" | "scroll" } | null>(null);

  function resetSwipeStyle() {
    const el = mainRef.current;
    if (!el) return;
    el.style.transition = "";
    el.style.transform = "";
  }

  // Единственная точка смены чата: сбрасывает свайп, поиск, typing-состояние
  // и убирает уведомления открытого чата.
  function openChat(chatId: string | null) {
    // Всё, что привязано к конкретному чату, при смене сбрасываем: иначе
    // ответ, правка или вложение из чата А уходили в чат Б.
    if (chatId !== selectedChatRef.current) {
      setMessages([]);
      setReplyTo(null);
      setEditing(null);
      setAttachments([]);
      setMediaError(null);
      showMenu(null);
      // Черновик у каждого чата свой, как в Telegram.
      setMessage(chatId ? (draftsRef.current.get(chatId) ?? "") : "");
      requestAnimationFrame(autoResize);
      // Новый чат открываем внизу, где бы ни был скролл в прошлом.
      atBottomRef.current = true;
      setAtBottom(true);
      lastMessageKeyRef.current = "";
      lastMessagesRawRef.current = "";
      setPinnedMessages([]);
      setPinnedIndex(0);
      setScheduledMessages([]);
      setScheduledOpen(false);
    }
    // Ref обновляем сразу, не дожидаясь рендера: по нему loadMessages
    // отбрасывает опоздавшие ответы прошлого чата.
    selectedChatRef.current = chatId;
    setSelectedChat(chatId);
    swipeRef.current = null;
    resetSwipeStyle();
    setTypingUsers([]);
    setChatSearchOpen(false);
    setChatSearchQuery("");
    setServerHits(null);
    setSearchHighlight(null);
    setGroupInfoOpen(false);
    if (chatId) setNotifs((prev) => prev.filter((n) => n.chatId !== chatId));
  }

  // Клик по push-уведомлению: service worker постит сообщение с chatId,
  // а прямые переходы приходят как /chat?chat=<id>.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const chatId = (event.data as { type?: string; chatId?: unknown } | null)?.chatId;
      if (typeof chatId === "string") openChat(chatId);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    const fromUrl = new URLSearchParams(window.location.search).get("chat");
    if (fromUrl) openChat(fromUrl);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  // openChat трогает только refs и сеттеры — старое замыкание работает верно.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Esc закрывает самое верхнее: фото, меню, пересылку, поиск, правку,
  // ответ — и только потом сам чат. Если открыт попап (профиль, настройки,
  // группа), он закрывается своим обработчиком, а чат не трогаем. Поле,
  // которое уже обработало Esc само, ставит preventDefault.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (popupUser || settingsOpen || contactsOpen || groupInfoOpen) return;
      if (lightbox) setLightbox(null);
      else if (menuFor) showMenu(null);
      else if (forwarding) setForwarding(null);
      else if (chatSearchOpen) {
        setChatSearchOpen(false);
        setChatSearchQuery("");
      } else if (editing) setEditing(null);
      else if (replyTo) setReplyTo(null);
      else if (selectedChatRef.current) openChat(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  // openChat и showMenu трогают только refs и сеттеры — старое замыкание работает верно.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, replyTo, lightbox, menuFor, forwarding, chatSearchOpen, popupUser, settingsOpen, contactsOpen, groupInfoOpen]);

  // Ctrl/Cmd+K — к строке поиска, откуда бы ни был фокус.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      if (selectedChatRef.current && window.innerWidth < 768) openChat(null);
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  // openChat трогает только refs и сеттеры — старое замыкание работает верно.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleTouchStart(e: React.TouchEvent) {
    if (!selectedChat || lightbox || e.touches.length !== 1) return;
    const t = e.touches[0];
    const target = e.target as HTMLElement;
    // Не перехватываем: край экрана (там системный жест «назад» в Safari),
    // блоки кода и таблицы (они листаются вбок), поля ввода и плееры.
    if (t.clientX < 24 || target.closest("pre, table, textarea, input, video, audio")) {
      swipeRef.current = null;
      return;
    }
    swipeRef.current = { x: t.clientX, y: t.clientY, dx: 0, mode: "undecided" };
  }

  // Тянем область чата вправо — она следует за пальцем (до 160px).
  // Направление решаем один раз за жест: начал вертикально — это скролл
  // до конца касания, даже если палец потом уйдёт вбок.
  function handleTouchMove(e: React.TouchEvent) {
    const swipe = swipeRef.current;
    const el = mainRef.current;
    if (!swipe || !el || swipe.mode === "scroll") return;
    const t = e.touches[0];
    const dx = t.clientX - swipe.x;
    const dy = t.clientY - swipe.y;
    if (swipe.mode === "undecided") {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      swipe.mode = Math.abs(dx) > Math.abs(dy) && dx > 0 ? "swipe" : "scroll";
      if (swipe.mode === "scroll") return;
    }
    swipe.dx = Math.max(0, Math.min(dx, 160));
    el.style.transition = "none";
    el.style.transform = `translateX(${swipe.dx}px)`;
  }

  function handleTouchEnd() {
    const swipe = swipeRef.current;
    swipeRef.current = null;
    const el = mainRef.current;
    if (!swipe || swipe.mode !== "swipe" || !el) return;
    if (swipe.dx > 70) {
      openChat(null);
      return;
    }
    // Не дотянули — возвращаем на место и снимаем transform после анимации:
    // пока он висит, fixed-элементы внутри <main> (меню, просмотр фото)
    // позиционируются от <main>, а не от экрана.
    el.style.transition = "transform 240ms cubic-bezier(0.3, 1.1, 0.4, 1)";
    el.style.transform = "translateX(0)";
    el.addEventListener("transitionend", resetSwipeStyle, { once: true });
  }

  // Для детекта входящих нужен актуальный открытый чат вне рендера.
  useEffect(() => {
    selectedChatRef.current = selectedChat;
  }, [selectedChat]);

  // Счётчик непрочитанных в заголовке вкладки и на иконке установленного
  // приложения (App Badging API) — как бейдж на iPhone.
  useEffect(() => {
    const total = chats.reduce((sum, c) => sum + (c.muted ? 0 : c.unread), 0);
    document.title = total > 0 ? `(${total}) Kilin` : "Kilin";
    const nav = navigator as Navigator & {
      setAppBadge?: (count?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    try {
      if (total > 0) void nav.setAppBadge?.(total).catch(() => undefined);
      else void nav.clearAppBadge?.().catch(() => undefined);
    } catch {
      // Браузер не умеет бейджи — хватит заголовка вкладки.
    }
  }, [chats]);

  // Поиск по всей истории чата на сервере: находит и расшифровки голосовых.
  useEffect(() => {
    const q = chatSearchQuery.trim();
    const chatId = selectedChat;
    if (!chatSearchOpen || !chatId || q.length < 2) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/chats/${chatId}/search?q=${encodeURIComponent(q)}`, {
          signal: controller.signal,
        });
        if (!response.ok) return;
        const data = (await response.json()) as { results: SearchHit[] };
        setServerHits({ query: q, hits: data.results });
      } catch {
        // Нет сети — остаётся поиск по загруженной ленте.
      }
    }, 250);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [chatSearchQuery, chatSearchOpen, selectedChat]);

  // «Поделиться → Kilin»: service worker положил присланное в кэш и открыл
  // /chat?share=<id>; без него текст приходит в адресе (?shareText=).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const shareId = params.get("share");
    const shareText = params.get("shareText");
    if (!shareId && !shareText) return;
    window.history.replaceState(null, "", "/chat");
    if (shareText) {
      window.setTimeout(() => setSharing({ text: shareText, file: null }), 0);
      return;
    }
    void (async () => {
      try {
        const cache = await caches.open("kilin-share");
        const metaResponse = await cache.match(`/share-data/${shareId}/meta`);
        if (!metaResponse) return;
        const meta = (await metaResponse.json()) as {
          title: string;
          text: string;
          url: string;
          files: { key: string; name: string; type: string }[];
        };
        let file: File | null = null;
        const first = meta.files[0];
        if (first) {
          const blob = await (await cache.match(first.key))?.blob();
          if (blob) file = new File([blob], first.name, { type: first.type || blob.type });
          await cache.delete(first.key);
        }
        await cache.delete(`/share-data/${shareId}/meta`);
        const text = [meta.title, meta.text, meta.url].filter((p) => p && p.trim()).join("\n");
        setSharing({ text, file });
      } catch {
        // Кэш недоступен — делиться нечем.
      }
    })();
  }, []);

  // Разрешение на системные уведомления. Просим сразу при заходе — на части
  // браузеров (macOS Safari, десктопный Chrome) промпт открывается и без жеста.
  // iOS Safari промпт даёт только по жесту, поэтому дублируем на первом
  // касании/клавише. Там же «заряжаем» звук (политика автоплея).
  useEffect(() => {
    const request = () => {
      if ("Notification" in window && Notification.permission === "default") {
        try {
          void Notification.requestPermission().then((result) => {
            // Разрешение выдано — сразу заводим push-подписку.
            if (result === "granted") void subscribeToPush();
          });
        } catch {
          // Промпт без жеста браузер отклонил — попросим на первом касании.
        }
      } else if ("Notification" in window && Notification.permission === "granted") {
        // Разрешение уже было выдано раньше — подписка могла не дожить
        // (обновление SW, чистка браузера): восстанавливаем.
        void subscribeToPush();
      }
    };
    const prime = () => {
      primeAudio();
      request();
    };
    request();
    window.addEventListener("pointerdown", prime, { once: true });
    window.addEventListener("keydown", prime, { once: true });
    return () => {
      window.removeEventListener("pointerdown", prime);
      window.removeEventListener("keydown", prime);
    };
  }, []);
  // Прокрутка только внутри ленты. scrollIntoView двигает и все родительские
  // контейнеры, включая саму страницу, — при открытой клавиатуре iOS это
  // сдвигало весь экран.
  function scrollToBottom() {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }

  // Опрос каждые 2с присылает новый массив даже без изменений, поэтому
  // докручиваем только когда в конце действительно появилось новое сообщение.
  useEffect(() => {
    const last = currentMessages[currentMessages.length - 1];
    const key = `${currentMessages.length}:${last?.id ?? ""}`;
    if (key === lastMessageKeyRef.current) return;
    lastMessageKeyRef.current = key;
    if (atBottomRef.current) scrollToBottom();
  }, [currentMessages]);

  // Лента меняет высоту (открылась клавиатура, выросло поле ввода,
  // догрузилась картинка) — если были внизу, остаёмся внизу.
  useEffect(() => {
    const el = scrollRef.current;
    const content = el?.firstElementChild;
    if (!el || !content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (atBottomRef.current) scrollToBottom();
    });
    observer.observe(el);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  // Мобильная клавиатура. iOS не уменьшает 100dvh при её открытии, а сдвигает
  // видимую область вниз по странице (offsetTop). Корневой контейнер
  // зафиксирован и повторяет видимую область: высота — vv.height,
  // верх — vv.offsetTop. При зуме щипком vv тоже сжимается, но это не
  // клавиатура — такие изменения пропускаем, иначе раскладка схлопывается.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    let frame = 0;
    const apply = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (vv.scale > 1.01) return;
        root.style.setProperty("--app-height", `${vv.height}px`);
        root.style.setProperty("--app-top", `${vv.offsetTop}px`);
        const keyboardOpen = window.innerHeight - vv.height > 120;
        if (keyboardOpen) {
          root.dataset.keyboard = "open";
        } else {
          delete root.dataset.keyboard;
          // После закрытия клавиатуры iOS иногда оставляет страницу
          // прокрученной — возвращаем на место.
          if (window.scrollY !== 0) window.scrollTo(0, 0);
        }
      });
    };
    apply();
    vv.addEventListener("resize", apply);
    vv.addEventListener("scroll", apply);
    return () => {
      cancelAnimationFrame(frame);
      vv.removeEventListener("resize", apply);
      vv.removeEventListener("scroll", apply);
      root.style.removeProperty("--app-height");
      root.style.removeProperty("--app-top");
      delete root.dataset.keyboard;
    };
  }, []);

  function openProfile(username: string) {
    // На десктопе профиль всплывает карточкой поверх чата, на мобильном — страницей.
    if (typeof window !== "undefined" && window.innerWidth >= 768) {
      setPopupUser(username);
    } else {
      router.push(`/profile/${username}`);
    }
  }

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
    atBottomRef.current = bottom;
    setAtBottom(bottom);
  }

  // Сообщение — в центр ленты. Считаем вручную, без scrollIntoView (см. scrollToBottom).
  function scrollToMessage(id: string) {
    const el = scrollRef.current;
    const target = document.getElementById(`msg-${id}`);
    if (!el || !target) return;
    const offset = target.getBoundingClientRect().top - el.getBoundingClientRect().top;
    el.scrollTo({
      top: el.scrollTop + offset - (el.clientHeight - target.offsetHeight) / 2,
      behavior: "smooth",
    });
  }

  const activeFolder = chatFilter.startsWith("folder:")
    ? folders.find((f) => `folder:${f.id}` === chatFilter) ?? null
    : null;
  const visibleChats = chats.filter((chat) => {
    // Фильтр и папка действуют, только пока не ищем: поиск — по всем чатам.
    if (!query.trim()) {
      if (chatFilter === "unread" && chat.unread === 0 && chat.id !== selectedChat) return false;
      if (chatFilter === "dm" && chat.kind !== "dm") return false;
      if (chatFilter === "group" && chat.kind !== "group") return false;
      if (activeFolder && !activeFolder.chatIds.includes(chat.id)) return false;
    }
    // Открыли личный чат и ушли, ничего не написав, — в списке его нет,
    // как в Telegram. Поддержка закреплена всегда.
    if (
      chat.kind === "dm" &&
      !chat.lastMessage &&
      chat.id !== selectedChat &&
      !isSupportUsername(chat.name)
    ) {
      return false;
    }
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const name = normalizeUsernameQuery(q);
    return (
      chat.name.toLowerCase().includes(name) ||
      displayName(chat.name, chat.fullName).toLowerCase().includes(q) ||
      (chat.lastMessage?.text.toLowerCase().includes(q) ?? false)
    );
  });
  // Люди из глобального поиска, с кем личного чата в выдаче ещё нет.
  const chatPeers = new Set(visibleChats.filter((c) => c.kind === "dm").map((c) => c.name));
  const newPeople = people.filter((p) => !chatPeers.has(p.username));
  const currentChat = chats.find((c) => c.id === selectedChat);
  const showStrangerNotice = !!currentChat?.stranger && !dismissedStrangers.has(currentChat.id);

  function dismissStranger(chatId: string) {
    setDismissedStrangers((prev) => {
      const next = new Set(prev).add(chatId);
      try {
        localStorage.setItem(STRANGER_OK_KEY, JSON.stringify([...next]));
      } catch {
        // Хранилище недоступно — памятка вернётся после перезагрузки.
      }
      return next;
    });
  }

  // Сколько сообщений сейчас в пути — для подписи «Отправка…» (фото и
  // голосовые на медленной сети летят заметное время).
  const [sendingCount, setSendingCount] = useState(0);

  // Своё сообщение из очереди — в ленту сразу, с часиками вместо галочки.
  function pendingFromOutbox(item: OutboxItem): ChatMessage & { chatId: string } {
    return {
      id: item.localId,
      chatId: item.chatId,
      text: item.text,
      timestamp: item.createdAt,
      sender: me.username,
      senderAvatar: me.avatar,
      senderEmoji: me.emoji,
      senderColor: me.color,
      senderGradient: me.gradient,
      isOwn: true,
      read: false,
      reactions: [],
      reply: item.reply,
      attachment: item.attachment
        ? { kind: item.attachment.kind, name: item.attachment.name, url: item.attachment.dataUrl }
        : null,
      edited: false,
      forwardedFrom: null,
      albumId: item.albumId ?? null,
      pending: true,
    };
  }

  // Очередь неотправленного: в памяти (с вложениями целиком) и копия в
  // localStorage — переживает перезагрузку и потерю сети.
  const outboxRef = useRef<OutboxItem[]>([]);
  const flushingRef = useRef(false);

  function saveOutbox(items: OutboxItem[]) {
    outboxRef.current = items;
    writeOutbox(me.username, items);
  }

  // Один POST из очереди: "ok", "network" (сервер недоступен — попробуем
  // ещё) или текст ошибки сервера (сообщение не примут и при повторе).
  async function postOutboxItem(item: OutboxItem): Promise<"ok" | "network" | { error: string }> {
    try {
      const response = await fetch(`/api/chats/${item.chatId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: item.text,
          replyTo: item.replyId,
          attachment: item.attachment,
          clientId: item.clientId,
          albumId: item.albumId ?? undefined,
        }),
      });
      if (response.ok) return "ok";
      if (response.status >= 500 || response.status === 429) return "network";
      if (response.status === 401) {
        router.push("/");
        return "network";
      }
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      return { error: data.error ?? "Сервер не принял сообщение" };
    } catch {
      return "network";
    }
  }

  // Досылает очередь по порядку. Сеть пропала — останавливаемся и ждём
  // следующего повода: сигнала сервера, события online, таймера.
  async function flushOutbox() {
    if (flushingRef.current || outboxRef.current.length === 0) return;
    flushingRef.current = true;
    const touched = new Set<string>();
    try {
      while (outboxRef.current.length > 0) {
        const item = outboxRef.current[0];
        const result = await postOutboxItem(item);
        if (result === "network") break;
        saveOutbox(outboxRef.current.filter((i) => i.localId !== item.localId));
        touched.add(item.chatId);
        if (result !== "ok") {
          setPendingMessages((list) => list.filter((m) => m.id !== item.localId));
          if (selectedChatRef.current === item.chatId) setMediaError(`Не отправлено: ${result.error}`);
        }
      }
    } finally {
      flushingRef.current = false;
    }
    // Настоящие сообщения и снятие черновиков — в одной перерисовке.
    const open = selectedChatRef.current;
    if (open && touched.has(open)) await loadMessages(open, false);
    const sent = new Set(outboxRef.current.map((i) => i.localId));
    setPendingMessages((list) => list.filter((m) => sent.has(m.id) || !touched.has(m.chatId)));
    if (touched.size > 0) void refreshChats();
  }

  // Что делать по сигналу сервера: перечитать список и открытый чат,
  // заодно дослать очередь неотправленного.
  useEffect(() => {
    realtimeHandlerRef.current = () => {
      void refreshChats();
      const chatId = selectedChatRef.current;
      if (chatId && document.visibilityState === "visible") void loadMessages(chatId, false);
      void flushOutbox();
    };
  });

  // Неотправленное с прошлого раза — обратно в ленту и в отправку.
  useEffect(() => {
    const saved = readOutbox(me.username);
    if (saved.length === 0) return;
    outboxRef.current = saved;
    const timer = window.setTimeout(() => {
      setPendingMessages((list) => [...list, ...saved.map(pendingFromOutbox)]);
      void flushOutbox();
    }, 0);
    return () => window.clearTimeout(timer);
    // Один раз при входе; flushOutbox читает очередь через ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Связь вернулась — досылаем. Пока в очереди что-то есть, пробуем и по таймеру.
  useEffect(() => {
    const onOnline = () => void flushOutbox();
    window.addEventListener("online", onOnline);
    const timer = window.setInterval(() => {
      if (outboxRef.current.length > 0) void flushOutbox();
    }, 15_000);
    return () => {
      window.removeEventListener("online", onOnline);
      window.clearInterval(timer);
    };
    // flushOutbox работает через refs — старое замыкание годится.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Возвращает текст ошибки или null, если сообщение принято: сервером
  // или в очередь (тогда оно уйдёт само, как появится связь).
  async function sendMessage(
    chatId: string,
    text: string,
    withAttachment: Attachment | null,
    replyId: string | null,
  ): Promise<string | null> {
    const item: OutboxItem = {
      localId: `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      clientId: newClientId(),
      chatId,
      text,
      replyId,
      reply: replyPreview(replyId),
      attachment: withAttachment,
      createdAt: Date.now(),
    };
    setSendingCount((n) => n + 1);
    setPendingMessages((list) => [...list, pendingFromOutbox(item)]);
    saveOutbox([...outboxRef.current, item]);
    try {
      // Очередь уже что-то досылает — встаём в конец, порядок не нарушится.
      if (flushingRef.current || outboxRef.current.length > 1) {
        void flushOutbox();
        return null;
      }
      flushingRef.current = true;
      let result: Awaited<ReturnType<typeof postOutboxItem>>;
      try {
        result = await postOutboxItem(item);
      } finally {
        flushingRef.current = false;
      }
      if (result === "network") {
        showFlash("Нет связи — отправим, как только она появится");
        return null;
      }
      saveOutbox(outboxRef.current.filter((i) => i.localId !== item.localId));
      if (result !== "ok") {
        setPendingMessages((list) => list.filter((m) => m.id !== item.localId));
        return result.error;
      }
    } finally {
      setSendingCount((n) => n - 1);
    }
    // Настоящее сообщение и снятие черновика — в одной перерисовке, без мигания.
    await loadMessages(chatId, false);
    setPendingMessages((list) => list.filter((m) => m.id !== item.localId));
    void refreshChats();
    return null;
  }

  function replyPreview(replyId: string | null): OutboxItem["reply"] {
    const source = replyId ? messages.find((m) => m.id === replyId) : undefined;
    if (!source) return null;
    return {
      id: source.id,
      sender: source.sender,
      text: source.text || attachmentLabel(source.attachment?.kind),
      attachment: source.attachment?.kind ?? null,
    };
  }

  // Альбом: каждое фото — своё сообщение с общим albumId, подпись и ответ —
  // у первого. Все встают в очередь разом, она досылает их по порядку.
  function sendAlbum(chatId: string, items: Attachment[], caption: string, replyId: string | null) {
    const albumId = newClientId();
    const now = Date.now();
    const reply = replyPreview(replyId);
    const queued: OutboxItem[] = items.map((attachment, index) => ({
      localId: `pending-${now}-${index}-${Math.random().toString(36).slice(2)}`,
      clientId: newClientId(),
      chatId,
      text: index === 0 ? caption : "",
      replyId: index === 0 ? replyId : null,
      reply: index === 0 ? reply : null,
      attachment,
      albumId,
      createdAt: now + index,
    }));
    setPendingMessages((list) => [...list, ...queued.map(pendingFromOutbox)]);
    saveOutbox([...outboxRef.current, ...queued]);
    void flushOutbox();
  }

  // Отложенная отправка: сообщение ждёт на сервере, в ленте его нет,
  // а над полем ввода видно «Отложенные».
  async function scheduleMessage(
    chatId: string,
    text: string,
    withAttachment: Attachment | null,
    replyId: string | null,
    sendAt: number,
  ): Promise<string | null> {
    setSendingCount((n) => n + 1);
    try {
      const response = await fetch(`/api/chats/${chatId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          replyTo: replyId,
          attachment: withAttachment,
          clientId: newClientId(),
          sendAt,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string; sendAt?: number };
      if (!response.ok) return data.error ?? "Сервер не принял сообщение";
      showFlash(`Отправим ${formatSendAt(data.sendAt ?? sendAt)}`);
    } catch {
      return "Нет связи с сервером";
    } finally {
      setSendingCount((n) => n - 1);
    }
    await loadMessages(chatId, false);
    return null;
  }

  async function scheduledAction(item: ScheduledMessage, action: "sendNow" | "cancel") {
    const chatId = selectedChatRef.current;
    if (!chatId) return;
    setScheduledMessages((list) => list.filter((m) => m.id !== item.id));
    try {
      const response = await fetch(`/api/chats/${chatId}/scheduled/${item.id}`, {
        method: action === "cancel" ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: action === "cancel" ? undefined : JSON.stringify({ action: "sendNow" }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setMediaError(data.error ?? "Не получилось");
      }
    } catch {
      setMediaError("Нет связи с сервером");
    }
    await loadMessages(chatId, false);
    void refreshChats();
  }

  // Метка «печатаю»: продлеваем не чаще TYPING_PING_MS, только при вводе текста.
  const lastTypingSentRef = useRef(0);
  function notifyTyping() {
    // В «Избранном» «печатает» некому показывать.
    if (!selectedChat || currentChat?.kind === "saved") return;
    const now = Date.now();
    if (now - lastTypingSentRef.current < TYPING_PING_MS) return;
    lastTypingSentRef.current = now;
    void fetch(`/api/chats/${selectedChat}/typing`, { method: "POST" });
  }

  async function toggleMute() {
    if (!currentChat) return;
    await fetch(`/api/chats/${currentChat.id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: currentChat.muted ? "unmute" : "mute" }),
    });
    await refreshChats();
  }

  // Закрепить/открепить сообщение в открытом чате.
  async function toggleMessagePin(msg: ChatMessage, pinned: boolean) {
    showMenu(null);
    const chatId = selectedChatRef.current;
    if (!chatId) return;
    try {
      const response = await fetch(`/api/chats/${chatId}/messages/${msg.id}/pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setMediaError(data.error ?? "Не получилось закрепить");
        return;
      }
    } catch {
      setMediaError("Нет связи с сервером");
      return;
    }
    setPinnedIndex(0);
    await loadMessages(chatId, false);
  }

  // Закрепить чат вверху списка (синхронно с iOS — хранится на сервере).
  async function toggleChatPin(chat: ChatSummary) {
    setChatMenu(null);
    setChats((list) => list.map((c) => (c.id === chat.id ? { ...c, pinned: !chat.pinned } : c)));
    try {
      const response = await fetch(`/api/chats/${chat.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: chat.pinned ? "unpin" : "pin" }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setSearchError(data.error ?? "Не получилось закрепить чат");
      }
    } catch {
      setSearchError("Нет связи с сервером");
    }
    await refreshChats();
  }

  // Весь список папок уходит на сервер целиком. null — сохранилось.
  async function saveFolders(next: ChatFolder[]): Promise<string | null> {
    try {
      const response = await fetch("/api/folders", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folders: next }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string; folders?: ChatFolder[] };
      if (!response.ok) return data.error ?? "Не получилось сохранить папки";
      setFolders(data.folders ?? next);
      if (chatFilter.startsWith("folder:") && !(data.folders ?? next).some((f) => `folder:${f.id}` === chatFilter)) {
        setChatFilter("all");
      }
      return null;
    } catch {
      return "Нет связи с сервером";
    }
  }

  async function toggleChatInFolder(folderId: string, chatId: string) {
    const next = folders.map((f) =>
      f.id === folderId
        ? {
            ...f,
            chatIds: f.chatIds.includes(chatId) ? f.chatIds.filter((id) => id !== chatId) : [...f.chatIds, chatId],
          }
        : f,
    );
    setFolders(next);
    const error = await saveFolders(next);
    if (error) setSearchError(error);
  }

  const savedChat = chats.find((c) => c.kind === "saved");
  // Короткая подтверждающая подпись под полем ввода («Сохранено…»).
  const [flash, setFlash] = useState<string | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  function showFlash(text: string) {
    setFlash(text);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlash(null), 2500);
  }

  // «В избранное» из меню сообщения: копия уходит в «Избранное»,
  // а мы остаёмся в текущем чате.
  async function saveToFavorites(msg: ChatMessage) {
    showMenu(null);
    const sourceChatId = selectedChat;
    if (!sourceChatId || !savedChat) return;
    try {
      const response = await fetch(`/api/chats/${sourceChatId}/messages/${msg.id}/forward`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: savedChat.id }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setMediaError(data.error ?? "Не удалось сохранить");
        return;
      }
    } catch {
      setMediaError("Нет связи — сообщение не сохранено");
      return;
    }
    showFlash("Сохранено в Избранное");
    void refreshChats();
  }

  // «Поделиться → Kilin»: выбрали чат — текст и файл ждут в поле ввода,
  // отправляет человек сам, можно дописать подпись. Выбор приходит через
  // состояние, а подстановка — в эффекте: openChat сбрасывает поле ввода.
  const [shareTarget, setShareTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!shareTarget) return;
    const timer = window.setTimeout(() => {
      setShareTarget(null);
      deliverShare(shareTarget);
    }, 0);
    return () => window.clearTimeout(timer);
    // deliverShare читает актуальное состояние на момент срабатывания.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareTarget]);

  function deliverShare(chatId: string) {
    const shared = sharing;
    setSharing(null);
    if (!shared) return;
    openChat(chatId);
    if (shared.text) {
      setMessage(shared.text);
      draftsRef.current.set(chatId, shared.text);
      requestAnimationFrame(autoResize);
    }
    if (shared.file) void pickAttachments([shared.file]);
    requestAnimationFrame(() => textareaRef.current?.focus());
  }

  async function handleSendForward(targetChatId: string) {
    if (!forwarding) return;
    const sourceChatId = selectedChat;
    if (!sourceChatId) return;
    const response = await fetch(
      `/api/chats/${sourceChatId}/messages/${forwarding.id}/forward`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chatId: targetChatId }),
      },
    );
    const data = (await response.json()) as { error?: string; chatId?: string };
    setForwarding(null);
    if (data.chatId) {
      await refreshChats();
      openChat(data.chatId);
    } else {
      setMediaError(data.error ?? "Не удалось переслать");
    }
  }

  async function handleCreateGroup(e: React.FormEvent) {
    e.preventDefault();
    if (dmBusy || !groupTitle.trim()) return;

    setDmError(null);
    setDmBusy(true);
    try {
      const response = await fetch("/api/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: groupTitle,
          members: groupMembers
            .split(/[,\s]+/)
            .map((n) => n.trim())
            .filter(Boolean),
        }),
      });
      const data = (await response.json()) as { error?: string; chatId?: string };

      if (!response.ok || !data.chatId) {
        setDmError(data.error ?? "Не получилось создать группу");
        return;
      }
      setNewChatOpen(false);
      setGroupTitle("");
      setGroupMembers("");
      setNewChatTab("dm");
      await refreshChats();
      openChat(data.chatId);
    } catch {
      setDmError("Нет связи с сервером");
    } finally {
      setDmBusy(false);
    }
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    await submitComposer(null);
  }

  // Отправка поля ввода: сейчас (sendAt = null) или в выбранное время.
  async function submitComposer(sendAt: number | null) {
    const text = message.trim();
    if ((!text && attachments.length === 0) || !selectedChat) return;

    setMessage("");
    draftsRef.current.delete(selectedChat);
    setReplyTo(null);
    setAttachments([]);
    setMediaError(null);
    if (textareaRef.current) textareaRef.current.style.height = "auto";
    // Своё сообщение показываем всегда, даже если листали историю выше.
    atBottomRef.current = true;
    setAtBottom(true);
    const chatId = selectedChat;
    const sentAttachments = attachments;
    const sentReply = replyTo;

    // Несколько фото сейчас — альбомом через очередь: ошибки она покажет сама.
    if (sentAttachments.length > 1 && sendAt === null) {
      sendAlbum(chatId, sentAttachments, text, sentReply?.id ?? null);
      return;
    }
    // Отложенные альбомом не собираются — каждое фото ждёт своего часа, подпись у первого.
    if (sentAttachments.length > 1 && sendAt !== null) {
      for (const [index, item] of sentAttachments.entries()) {
        const failed = await scheduleMessage(
          chatId,
          index === 0 ? text : "",
          item,
          index === 0 ? (sentReply?.id ?? null) : null,
          sendAt,
        );
        if (failed) {
          setMediaError(`Не отправлено: ${failed}`);
          return;
        }
      }
      return;
    }

    const sentAttachment = sentAttachments[0] ?? null;
    const error =
      sendAt === null
        ? await sendMessage(chatId, text, sentAttachment, sentReply?.id ?? null)
        : await scheduleMessage(chatId, text, sentAttachment, sentReply?.id ?? null, sendAt);
    if (!error) return;

    // Не ушло — возвращаем всё в поле, а не теряем молча. Если человек уже
    // начал новое сообщение или ушёл в другой чат, его не перетираем.
    if (selectedChatRef.current === chatId) {
      setMessage((current) => {
        const restored = current || message;
        draftsRef.current.set(chatId, restored);
        return restored;
      });
      setAttachments((current) => (current.length > 0 ? current : sentAttachments));
      setReplyTo((current) => current ?? sentReply);
      setMediaError(`Не отправлено: ${error}`);
      requestAnimationFrame(autoResize);
    } else if (!draftsRef.current.get(chatId)) {
      draftsRef.current.set(chatId, message);
    }
  }

  // ----- Звонки (WebRTC) -----
  const [callPhase, setCallPhaseState] = useState<CallPhase>("idle");
  const [callChatId, setCallChatIdState] = useState<string | null>(null);
  const [callMuted, setCallMuted] = useState(false);
  const [callSeconds, setCallSeconds] = useState(0);
  const [callNote, setCallNote] = useState<string | null>(null);
  const [callQuality, setCallQuality] = useState<CallQuality>("good");
  const [callMinimized, setCallMinimized] = useState(false);
  const callSessionRef = useRef<CallSession | null>(null);
  const incomingRef = useRef<{ offer: Sdp; rev: number } | null>(null);
  // Фаза и чат звонка живут и в ref: колбэки WebRTC и опрос читают их
  // сразу, не дожидаясь перерисовки.
  const callPhaseRef = useRef<CallPhase>("idle");
  const callChatIdRef = useRef<string | null>(null);
  const callRoleRef = useRef<"from" | "to" | null>(null);
  const activeCallIdRef = useRef<string | null>(null);
  // Номер переговоров: у звонящего — его последнего offer, у принимающего —
  // последнего offer, на который он ответил.
  const callRevRef = useRef(0);
  // С какого момента нет связи (0 — связь есть или ещё не нужна).
  const troubleSinceRef = useRef(0);
  const lastRestartRef = useRef(0);
  const connectedOnceRef = useRef(false);
  const missingCallRef = useRef(0);
  const callTimeoutsRef = useRef<number[]>([]);
  const stopToneRef = useRef<(() => void) | null>(null);
  const callTimerRef = useRef<number | null>(null);

  const setCallPhase = (phase: CallPhase) => {
    callPhaseRef.current = phase;
    setCallPhaseState(phase);
  };
  const setCallChatId = (chatId: string | null) => {
    callChatIdRef.current = chatId;
    setCallChatIdState(chatId);
  };

  const stopTone = () => {
    stopToneRef.current?.();
    stopToneRef.current = null;
  };
  const startTone = (kind: "ring" | "ringback") => {
    stopTone();
    stopToneRef.current = playCallTone(kind);
  };

  // Таймауты звонка («не отвечает», «пропущенный»). Копим, чтобы сброс
  // убирал их все: иначе таймер прошлого звонка обрывал следующий.
  const callLater = (fn: () => void, ms: number) => {
    callTimeoutsRef.current.push(window.setTimeout(fn, ms));
  };
  const clearCallTimeouts = () => {
    callTimeoutsRef.current.forEach((id) => clearTimeout(id));
    callTimeoutsRef.current = [];
  };

  const stopCallTimer = () => {
    if (callTimerRef.current) {
      clearInterval(callTimerRef.current);
      callTimerRef.current = null;
    }
  };

  // Полный сброс: закрыть WebRTC, остановить звуки и таймеры.
  function teardownCall() {
    callSessionRef.current?.cleanup();
    callSessionRef.current = null;
    incomingRef.current = null;
    callRoleRef.current = null;
    activeCallIdRef.current = null;
    callRevRef.current = 0;
    troubleSinceRef.current = 0;
    lastRestartRef.current = 0;
    connectedOnceRef.current = false;
    missingCallRef.current = 0;
    stopTone();
    stopCallTimer();
    clearCallTimeouts();
    setCallMuted(false);
    setCallSeconds(0);
    setCallQuality("good");
    setCallMinimized(false);
  }

  // Закончить звонок. С причиной экран ещё пару секунд показывает её,
  // а не просто исчезает.
  function finishCall(note?: string) {
    teardownCall();
    if (!note) {
      setCallNote(null);
      setCallPhase("idle");
      setCallChatId(null);
      return;
    }
    setCallNote(note);
    setCallPhase("ended");
    callLater(() => {
      if (callPhaseRef.current !== "ended") return;
      setCallNote(null);
      setCallPhase("idle");
      setCallChatId(null);
    }, 3000);
  }

  // Состояние WebRTC-соединения: первое «connected» запускает разговор,
  // обрыв включает «Восстанавливаем связь…» и переподключение.
  function watchPeer(pc: RTCPeerConnection) {
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        troubleSinceRef.current = 0;
        setCallQuality("good");
        if (!connectedOnceRef.current) {
          connectedOnceRef.current = true;
          stopTone();
          setCallPhase("active");
          setCallSeconds(0);
          stopCallTimer();
          callTimerRef.current = window.setInterval(() => setCallSeconds((s) => s + 1), 1000);
        }
      } else if (pc.connectionState === "disconnected" || pc.connectionState === "failed") {
        if (!troubleSinceRef.current) troubleSinceRef.current = Date.now();
        if (connectedOnceRef.current) setCallQuality("lost");
      }
    };
  }

  // Ответ ушёл собеседнику — отсчёт «ждём соединения» идёт с этого момента,
  // а не с набора номера (иначе поздно взятая трубка сразу обрывалась).
  // Перезапуски во время первого соединения окно не продлевают.
  function beginConnecting() {
    if (connectedOnceRef.current) return;
    if (!troubleSinceRef.current) troubleSinceRef.current = Date.now();
    if (callPhaseRef.current !== "connecting") setCallPhase("connecting");
  }

  // Звонящий перезапускает ICE: сменилась сеть или соединение не поднялось.
  async function restartConnection(chatId: string, session: CallSession) {
    lastRestartRef.current = Date.now();
    try {
      const offer = await session.makeOffer(true);
      if (callSessionRef.current !== session) return;
      const result = await sendSignal({ action: "reoffer", chatId, sdp: offer });
      if (result.ok && typeof result.data.rev === "number") {
        callRevRef.current = result.data.rev;
        session.resumeTrickle();
      }
    } catch {
      // Следующая попытка — через несколько секунд.
    }
  }

  // Сторож соединения, вызывается каждым тиком опроса.
  function superviseConnection(chatId: string, session: CallSession) {
    const since = troubleSinceRef.current;
    const phase = callPhaseRef.current;
    if (!since || (phase !== "connecting" && phase !== "active")) return;
    const elapsed = Date.now() - since;
    if (elapsed > 30_000) {
      void sendSignal({ action: "end", chatId });
      finishCall(connectedOnceRef.current ? "Связь потеряна" : "Не удалось соединиться — проверьте интернет");
      return;
    }
    // Перезапуск делает только звонящий, чтобы обе стороны не слали offer
    // одновременно. После обрыва — почти сразу, при первом соединении —
    // если за 10 секунд не поднялось.
    const wait = connectedOnceRef.current ? 2_500 : 10_000;
    if (callRoleRef.current === "from" && elapsed > wait && Date.now() - lastRestartRef.current > 8_000) {
      void restartConnection(chatId, session);
    }
  }

  function endedNote(call: NonNullable<CallSignal["call"]>, phase: CallPhase): string {
    if (call.lost) return "Связь потеряна";
    if (phase === "calling") return call.endedBy === "to" ? "Звонок отклонён" : "Звонок завершён";
    if (phase === "incoming") return "Пропущенный звонок";
    return "Звонок завершён";
  }

  function receiveIncomingCall(call: NonNullable<CallSignal["call"]>) {
    if (!call.offer) return;
    teardownCall();
    incomingRef.current = { offer: call.offer, rev: call.rev };
    activeCallIdRef.current = call.id;
    callRoleRef.current = "to";
    setCallNote(null);
    setCallChatId(call.chatId);
    setCallPhase("incoming");
    startTone("ring");
    vibrate();
    // Не взяли трубку за 45 секунд — снимаем вызов сами.
    callLater(() => {
      if (callPhaseRef.current !== "incoming") return;
      void sendSignal({ action: "decline", chatId: call.chatId });
      finishCall("Пропущенный звонок");
    }, 45_000);
  }

  // Поднять трубку у принимающего.
  async function acceptIncomingCall() {
    const chatId = callChatIdRef.current;
    const incoming = incomingRef.current;
    if (!chatId || !incoming || callPhaseRef.current !== "incoming") return;
    stopTone();
    clearCallTimeouts();
    setCallPhase("connecting");
    try {
      const session = await createCallSession((candidate) => {
        void sendSignal({ action: "ice", chatId, candidate: candidate.toJSON() });
      });
      // Пока ждали микрофон, звонок могли сбросить.
      if ((callPhaseRef.current as CallPhase) !== "connecting" || callChatIdRef.current !== chatId) {
        session.cleanup();
        return;
      }
      callSessionRef.current = session;
      watchPeer(session.pc);
      const answer = await session.acceptOffer(incoming.offer);
      if (callSessionRef.current !== session) return;
      const result = await sendSignal({ action: "answer", chatId, sdp: answer, rev: incoming.rev });
      if (callSessionRef.current !== session) return;
      if (!result.ok) {
        finishCall(result.data.error ?? "Звонок уже завершён");
        return;
      }
      callRevRef.current = incoming.rev;
      session.resumeTrickle();
      beginConnecting();
    } catch (err) {
      void sendSignal({ action: "decline", chatId });
      finishCall(err instanceof Error ? err.message : "Не удалось принять звонок");
    }
  }

  function declineIncomingCall() {
    const chatId = callChatIdRef.current;
    if (chatId) void sendSignal({ action: "decline", chatId });
    finishCall();
  }

  // Позвонить в текущий чат (кнопка в шапке).
  async function startOutgoingCall() {
    const phase = callPhaseRef.current;
    if ((phase !== "idle" && phase !== "ended") || !currentChat) return;
    const chatId = currentChat.id;
    teardownCall();
    setCallNote(null);
    setCallChatId(chatId);
    callRoleRef.current = "from";
    setCallPhase("calling");
    try {
      const session = await createCallSession((candidate) => {
        void sendSignal({ action: "ice", chatId, candidate: candidate.toJSON() });
      });
      if (callPhaseRef.current !== "calling" || callChatIdRef.current !== chatId) {
        session.cleanup();
        return;
      }
      callSessionRef.current = session;
      watchPeer(session.pc);
      const offer = await session.makeOffer();
      if (callSessionRef.current !== session) return;
      const result = await sendSignal({ action: "start", chatId, sdp: offer });
      if (callSessionRef.current !== session) {
        // Сбросили, пока звонок создавался, — снимаем его на сервере.
        if (result.ok) void sendSignal({ action: "cancel", chatId });
        return;
      }
      if (!result.ok || !result.data.call) {
        finishCall(result.data.error ?? "Не удалось позвонить");
        return;
      }
      activeCallIdRef.current = result.data.call.id;
      callRevRef.current = 0;
      session.resumeTrickle();
      startTone("ringback");
      callLater(() => {
        if (callPhaseRef.current !== "calling") return;
        void sendSignal({ action: "cancel", chatId });
        finishCall("Не отвечает");
      }, 45_000);
    } catch (err) {
      finishCall(err instanceof Error ? err.message : "Не удалось позвонить");
    }
  }

  // Сброс со стороны звонящего или завершение разговора.
  function hangUpCall() {
    const chatId = callChatIdRef.current;
    const phase = callPhaseRef.current;
    if (chatId && phase !== "idle" && phase !== "ended") {
      // Пока гудки — снимаем вызов, после ответа — завершаем.
      void sendSignal({ action: phase === "calling" ? "cancel" : "end", chatId });
    }
    finishCall();
  }

  function toggleCallMute() {
    const next = !callMuted;
    setCallMuted(next);
    callSessionRef.current?.setMuted(next);
  }

  // Список STUN/TURN заранее: к нажатию «Позвонить» он уже в кэше.
  useEffect(() => {
    void loadIceServers();
  }, []);

  // Универсальный опрос сигналинга. Не в звонке — ловим входящий (раз в
  // 2 секунды), в звонке — answer, кандидаты, перезапуски и финал (раз в секунду).
  useEffect(() => {
    if (callPhase === "ended") return;
    let alive = true;
    let busy = false;
    const tick = async () => {
      // Медленный ответ сервера не должен наслаивать опросы друг на друга.
      if (!alive || busy) return;
      busy = true;
      try {
        const phase = callPhaseRef.current;
        const chatId = callChatIdRef.current;
        const signal = await pollSignal(phase === "idle" ? null : chatId);
        if (!alive || callPhaseRef.current !== phase || callChatIdRef.current !== chatId) return;
        const call = signal.call;

        if (phase === "idle") {
          if (call && call.role === "to" && call.status === "ringing" && call.offer) {
            receiveIncomingCall(call);
          }
          return;
        }
        if (!chatId || !activeCallIdRef.current) return;

        // Звонка нет или он уже другой: запись удалили или она протухла.
        // Три ответа подряд — не случайность.
        if (!call || call.id !== activeCallIdRef.current) {
          missingCallRef.current += 1;
          if (missingCallRef.current >= 3) finishCall(phase === "incoming" ? "Пропущенный звонок" : "Звонок завершён");
          return;
        }
        missingCallRef.current = 0;

        if (call.status === "ended") {
          finishCall(endedNote(call, phase));
          return;
        }
        if (phase === "incoming") {
          // Трубку взяли на другом устройстве этого же аккаунта.
          if (call.status === "active") finishCall("Принят на другом устройстве");
          return;
        }

        const session = callSessionRef.current;
        if (!session) return;
        for (const candidate of signal.ice) {
          await session.applyCandidate(candidate).catch(() => undefined);
        }

        // Звонящему пришёл answer на последний offer.
        if (
          call.role === "from" &&
          call.answer &&
          call.rev === callRevRef.current &&
          session.pc.signalingState === "have-local-offer"
        ) {
          await session.applyAnswer(call.answer);
          beginConnecting();
        }

        // Звонящий перезапустил соединение — отвечаем на новый offer.
        if (call.role === "to" && call.status === "active" && call.offer && call.rev > callRevRef.current) {
          callRevRef.current = call.rev;
          const answer = await session.acceptOffer(call.offer);
          const result = await sendSignal({ action: "answer", chatId, sdp: answer, rev: call.rev });
          if (result.ok) session.resumeTrickle();
        }

        superviseConnection(chatId, session);
      } catch {
        // Сеть мигнула — следующий тик повторит.
      } finally {
        busy = false;
      }
    };
    const interval = window.setInterval(() => void tick(), callPhase === "idle" ? 2000 : 1000);
    return () => {
      alive = false;
      clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callPhase]);

  // Качество связи во время разговора: задержка и потери пакетов за 2 секунды.
  useEffect(() => {
    if (callPhase !== "active") return;
    let previous = { lost: 0, received: 0 };
    const interval = window.setInterval(async () => {
      const session = callSessionRef.current;
      if (!session || troubleSinceRef.current) return;
      try {
        const stats = await session.readStats();
        const lost = stats.lost - previous.lost;
        const received = stats.received - previous.received;
        previous = { lost: stats.lost, received: stats.received };
        const lossRate = lost + received > 0 ? lost / (lost + received) : 1;
        const weak = (stats.rtt ?? 0) > 0.45 || lossRate > 0.08;
        if (!troubleSinceRef.current) setCallQuality(weak ? "weak" : "good");
      } catch {
        // Статистика недоступна — оставляем как есть.
      }
    }, 2000);
    return () => clearInterval(interval);
  }, [callPhase]);

  // Ушли со страницы во время звонка — закрываем микрофон и линию.
  useEffect(() => {
    return () => {
      const chatId = callChatIdRef.current;
      const phase = callPhaseRef.current;
      if (chatId && phase !== "idle" && phase !== "ended") {
        void sendSignal({ action: phase === "calling" ? "cancel" : "end", chatId });
      }
      callSessionRef.current?.cleanup();
      stopToneRef.current?.();
      callTimeoutsRef.current.forEach((id) => clearTimeout(id));
      if (callTimerRef.current) clearInterval(callTimerRef.current);
    };
  }, []);

  // ----- Голосовые сообщения -----
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recorderMimeRef = useRef<string | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const recordTimerRef = useRef<number | null>(null);
  const sendVoiceRef = useRef(false); // true = после остановки отправить, false = отменить
  // Чат и ответ фиксируем на момент старта записи — переключение чата
  // посреди записи не должно уводить голосовое не туда.
  const voiceTargetRef = useRef<{ chatId: string; replyId: string | null } | null>(null);

  async function startRecording() {
    setMediaError(null);
    if (!selectedChat) return;
    // iOS должен получить запрос микрофона прямо из жеста пользователя —
    // никаких await до getUserMedia, иначе Safari молча отклонит его.
    if (!navigator.mediaDevices?.getUserMedia) {
      setMediaError(micUnavailableReason());
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      setMediaError(micUnavailableReason());
      return;
    }
    try {
      voiceTargetRef.current = { chatId: selectedChat, replyId: replyTo?.id ?? null };
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      let recorder: MediaRecorder;
      try {
        recorder = createAudioRecorder(stream);
      } catch {
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        setMediaError("Браузер не умеет записывать звук — обновите iOS");
        return;
      }
      recorderMimeRef.current = recorder.mimeType || "audio/webm";
      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      // Часть версий Safari вызывает onstop раньше последнего ondataavailable —
      // короткая пауза не даёт потерять хвост записи.
      recorder.onstop = () => window.setTimeout(() => void finishRecording(), 150);
      recorder.start(250);
      recorderRef.current = recorder;
      sendVoiceRef.current = true;
      setRecordSeconds(0);
      setRecording(true);
      const startedAt = Date.now();
      recordTimerRef.current = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - startedAt) / 1000);
        setRecordSeconds(elapsed);
        if (elapsed >= MAX_RECORD_SECONDS) stopRecording(true);
      }, 250);
    } catch (err) {
      const name = err instanceof DOMException ? err.name : "";
      if (name === "NotAllowedError") {
        // Пользователь (или iOS) отказал: подсказываем, где включить.
        setMediaError("Нет доступа к микрофону — разрешите его для Safari в Настройках");
      } else if (name === "NotFoundError" || name === "OverconstrainedError") {
        setMediaError("Микрофон не найден");
      } else {
        setMediaError("Не удалось начать запись — попробуйте ещё раз");
      }
    }
  }

  function stopRecording(send: boolean) {
    sendVoiceRef.current = send;
    if (recordTimerRef.current) {
      clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    setRecording(false);
    recorderRef.current?.stop();
    recorderRef.current = null;
  }

  // Микрофон остановился: треки закрываем, при отправке собираем blob → dataURL
  // и улетает сообщение с вложением.
  async function finishRecording() {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;

    const chunks = chunksRef.current;
    chunksRef.current = [];
    const target = voiceTargetRef.current;
    voiceTargetRef.current = null;
    if (!sendVoiceRef.current || chunks.length === 0 || !target) return;

    try {
      const blob = new Blob(chunks, { type: recorderMimeRef.current ?? "audio/webm" });
      const dataUrl = await blobToDataUrl(blob);
      if (dataUrl.length > MAX_AUDIO_DATAURL) {
        setMediaError("Голосовое слишком длинное");
        return;
      }
      const ext = blob.type.includes("mp4") ? "m4a" : "webm";
      atBottomRef.current = true;
      const error = await sendMessage(target.chatId, "", { kind: "audio", dataUrl, name: `voice.${ext}` }, target.replyId);
      if (error) setMediaError(`Голосовое не отправлено: ${error}`);
    } catch {
      setMediaError("Не удалось сохранить запись");
    }
  }

  // Закрыли вкладку во время записи — не оставляем живой микрофон.
  useEffect(() => {
    return () => {
      if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      recorderRef.current?.stop();
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  async function toggleReaction(messageId: string, emoji: string) {
    if (!selectedChat) return;
    showMenu(null);
    await fetch(`/api/chats/${selectedChat}/messages/${messageId}/reactions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ emoji }),
    });
    await loadMessages(selectedChat, false);
  }

  // Несколько файлов разом (выбор, вставка): каждое — в список, не больше MAX_ALBUM.
  async function pickAttachments(files: File[]) {
    setMediaError(null);
    const room = MAX_ALBUM - attachments.length;
    if (files.length > room) setMediaError(`Не больше ${MAX_ALBUM} фото и видео за раз`);
    for (const file of files.slice(0, Math.max(0, room))) await pickAttachment(file);
  }

  function addAttachment(item: Attachment) {
    setAttachments((list) => (list.length >= MAX_ALBUM ? list : [...list, item]));
  }

  // Фото сжимаем canvas'ом, видео берём как есть (с лимитом размера).
  async function pickAttachment(file: File) {
    if (file.type.startsWith("image/")) {
      try {
        const bitmap = await createImageBitmap(file);
        const maxSide = 1280;
        const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(bitmap.width * scale);
        canvas.height = Math.round(bitmap.height * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("no ctx");
        ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
        if (dataUrl.length > MAX_IMAGE_DATAURL) {
          setMediaError("Фото слишком большое даже после сжатия");
          return;
        }
        addAttachment({ kind: "image", dataUrl, name: file.name });
      } catch {
        setMediaError("Не удалось прочитать картинку");
      }
    } else if (file.type.startsWith("video/")) {
      if (file.size > MAX_VIDEO_FILE) {
        setMediaError("Видео — не больше 4 МБ");
        return;
      }
      const dataUrl = await new Promise<string | null>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
      });
      if (dataUrl) addAttachment({ kind: "video", dataUrl, name: file.name });
      else setMediaError("Не удалось прочитать видео");
    } else {
      setMediaError("Можно прикрепить только фото или видео");
    }
  }

  async function saveEdit() {
    if (!editing || !selectedChat) return;
    const text = editing.text.trim();
    if (!text) return;
    try {
      const response = await fetch(`/api/chats/${selectedChat}/messages/${editing.id}/edit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        setMediaError(data.error ?? "Не удалось сохранить правку");
        return;
      }
    } catch {
      setMediaError("Нет связи — правка не сохранена");
      return;
    }
    setMediaError(null);
    setEditing(null);
    await loadMessages(selectedChat, false);
    void refreshChats();
  }

  async function removeMessage(messageId: string) {
    if (!selectedChat) return;
    showMenu(null);
    await fetch(`/api/chats/${selectedChat}/messages/${messageId}/delete`, {
      method: "POST",
    });
    await loadMessages(selectedChat, false);
    void refreshChats();
  }

  async function copyMessage(text: string) {
    showMenu(null);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Нет доступа к буферу (старый браузер) — просто закрываем меню.
    }
  }

  async function handleLogout() {
    clearOutbox(me.username);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      localStorage.removeItem("auth");
      router.push("/");
      router.refresh();
    }
  }

  // Открыть личный чат с человеком. Собеседник увидит чат только
  // с первым сообщением — до этого он есть лишь у вас.
  async function startDm(username: string): Promise<string | null> {
    if (dmBusy) return null;
    setDmError(null);
    setDmBusy(true);
    try {
      const response = await fetch("/api/chats", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username }),
      });
      const data = (await response.json()) as { error?: string; chatId?: string };
      if (!response.ok || !data.chatId) return data.error ?? "Не получилось открыть чат";
      setNewChatOpen(false);
      setDmUsername("");
      setQuery("");
      await refreshChats();
      openChat(data.chatId);
      requestAnimationFrame(() => textareaRef.current?.focus());
      return null;
    } catch {
      return "Нет связи с сервером";
    } finally {
      setDmBusy(false);
    }
  }

  async function handleCreateDm(e: React.FormEvent) {
    e.preventDefault();
    if (!dmUsername.trim()) return;
    const error = await startDm(dmUsername);
    if (error) setDmError(error);
  }

  // Строка поиска: Enter открывает первый результат, Esc очищает её.
  function handleSearchKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape" && query) {
      e.preventDefault();
      setQuery("");
      return;
    }
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (visibleChats[0]) {
      openChat(visibleChats[0].id);
      setQuery("");
    } else if (newPeople[0]) {
      void pickPerson(newPeople[0].username);
    }
  }

  async function pickPerson(username: string) {
    setSearchError(null);
    const error = await startDm(username);
    if (error) setSearchError(error);
  }

  // Группировка по календарным дням. Ключ — сам день, а не подпись:
  // «5 мая» прошлого и этого года не должны слипаться в одну группу.
  // Подряд идущие фото/видео одного альбома — одна сетка в пузыре первого.
  const groupedMessages: { day: string; date: string; messages: ShownMessage[] }[] = [];
  currentMessages.forEach((msg) => {
    const day = new Date(msg.timestamp).toDateString();
    const last = groupedMessages[groupedMessages.length - 1];
    const previous = last?.day === day ? last.messages[last.messages.length - 1] : undefined;
    if (
      previous &&
      msg.albumId &&
      previous.albumId === msg.albumId &&
      previous.sender === msg.sender &&
      isVisualMedia(previous.attachment) &&
      isVisualMedia(msg.attachment)
    ) {
      previous.album = [...(previous.album ?? [previous]), msg];
      return;
    }
    const shown: ShownMessage = { ...msg };
    if (last?.day === day) {
      last.messages.push(shown);
    } else {
      groupedMessages.push({ day, date: getDateSeparator(msg.timestamp), messages: [shown] });
    }
  });

  // ----- Долгое нажатие на сообщение открывает меню (тач-экраны) -----
  const longPressRef = useRef<{ timer: number; x: number; y: number } | null>(null);
  const longPressFiredRef = useRef(false);

  function cancelLongPress() {
    if (longPressRef.current) clearTimeout(longPressRef.current.timer);
    longPressRef.current = null;
  }

  // Долгое нажатие по чату в списке (телефон) — меню закрепления и папок.
  const chatLongPressRef = useRef<{ timer: number | null; x: number; y: number; fired: boolean }>({
    timer: null,
    x: 0,
    y: 0,
    fired: false,
  });

  function chatRowPointerDown(e: React.PointerEvent, chatId: string) {
    if (e.pointerType !== "touch") return;
    const state = chatLongPressRef.current;
    if (state.timer) window.clearTimeout(state.timer);
    state.fired = false;
    state.x = e.clientX;
    state.y = e.clientY;
    const { clientX, clientY } = e;
    state.timer = window.setTimeout(() => {
      state.timer = null;
      state.fired = true;
      try {
        navigator.vibrate?.(10);
      } catch {
        // Без вибрации — не страшно.
      }
      openChatMenu(chatId, clientX, clientY);
    }, 450);
  }

  function chatRowPointerMove(e: React.PointerEvent) {
    const state = chatLongPressRef.current;
    if (state.timer && Math.hypot(e.clientX - state.x, e.clientY - state.y) > 10) {
      window.clearTimeout(state.timer);
      state.timer = null;
    }
  }

  // Отпустили палец: click после сработавшего долгого нажатия гасим.
  function chatRowPointerUp() {
    const state = chatLongPressRef.current;
    if (state.timer) window.clearTimeout(state.timer);
    state.timer = null;
    if (state.fired) window.setTimeout(() => (state.fired = false), 400);
  }

  function bubblePointerDown(e: React.PointerEvent, id: string) {
    if (e.pointerType !== "touch") return;
    cancelLongPress();
    longPressFiredRef.current = false;
    const timer = window.setTimeout(() => {
      longPressRef.current = null;
      longPressFiredRef.current = true;
      try {
        navigator.vibrate?.(10);
      } catch {
        // Без вибрации — не страшно.
      }
      showMenu(id);
    }, 450);
    longPressRef.current = { timer, x: e.clientX, y: e.clientY };
  }

  // Палец поехал — это скролл или свайп, а не долгое нажатие.
  function bubblePointerMove(e: React.PointerEvent) {
    const start = longPressRef.current;
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancelLongPress();
  }

  // Палец отпустили. Если меню уже открылось, следом браузер пришлёт click —
  // он попадёт в пузырь (открыл бы фото) или в оверлей под пальцем (закрыл бы
  // только что открытое меню). Флаг гасит этот один click и сам снимается.
  function bubblePointerUp() {
    cancelLongPress();
    if (longPressFiredRef.current) {
      window.setTimeout(() => {
        longPressFiredRef.current = false;
      }, 400);
    }
  }

  function bubbleClickCapture(e: React.MouseEvent) {
    if (!longPressFiredRef.current) return;
    e.preventDefault();
    e.stopPropagation();
  }

  // Поиск внутри открытого чата: ответ сервера (вся история, расшифровки
  // голосовых), а пока он не пришёл — по уже загруженной ленте.
  const chatSearch = chatSearchQuery.trim().toLowerCase();
  const searchResults: SearchHit[] | null =
    chatSearchOpen && chatSearch
      ? serverHits && serverHits.query.toLowerCase() === chatSearch
        ? serverHits.hits
        : currentMessages
            .filter(
              (m) =>
                m.text.toLowerCase().includes(chatSearch) ||
                (m.transcript?.toLowerCase().includes(chatSearch) ?? false) ||
                (m.attachment?.name.toLowerCase().includes(chatSearch) ?? false),
            )
            .reverse()
            .map((m) => ({
              id: m.id,
              text: m.text || m.transcript || m.attachment?.name || "",
              sender: m.sender,
              isOwn: m.isOwn,
              timestamp: m.timestamp,
              attachment: m.attachment?.kind ?? null,
            }))
      : null;

  // Переход к найденному сообщению: подсветка пузыря на пару секунд.
  function jumpToMessage(id: string) {
    setSearchHighlight(id);
    scrollToMessage(id);
    window.setTimeout(
      () => setSearchHighlight((cur) => (cur === id ? null : cur)),
      1800,
    );
  }

  // Авторастинг textarea: высота = содержимое, максимум ~5 строк.
  function autoResize() {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }

  // Окно «Новый чат» под кнопкой в шапке списка: личный чат с подсказками
  // по имени или группа.
  function renderNewChat() {
    return (
      <>
        <button
          aria-hidden
          tabIndex={-1}
          className="fixed inset-0 z-10 cursor-default"
          onClick={() => setNewChatOpen(false)}
        />
        <div className="popup-enter absolute left-3 right-3 top-full z-20 -mt-2 rounded-[16px] bg-card p-3 shadow-[0_8px_30px_rgba(16,20,24,0.12)] ring-1 ring-ink/8">
          {/* Вкладки: личный чат или группа */}
          <div className="mb-2 grid grid-cols-2 gap-1 rounded-[10px] bg-ink/5 p-1">
            <button
              type="button"
              onClick={() => {
                setNewChatTab("dm");
                setDmError(null);
              }}
              className={`rounded-[8px] px-2 py-1 text-[0.8rem] font-medium transition-colors ${
                newChatTab === "dm" ? "bg-card text-ink shadow-sm" : "text-ink-muted"
              }`}
            >
              Личный чат
            </button>
            <button
              type="button"
              onClick={() => {
                setNewChatTab("group");
                setDmError(null);
              }}
              className={`rounded-[8px] px-2 py-1 text-[0.8rem] font-medium transition-colors ${
                newChatTab === "group" ? "bg-card text-ink shadow-sm" : "text-ink-muted"
              }`}
            >
              Группа
            </button>
          </div>
          {newChatTab === "dm" ? (
            <form onSubmit={handleCreateDm} noValidate>
              <p className="mb-2 px-1 text-[0.8rem] text-ink-muted">
                Собеседник увидит чат, когда вы напишете первое сообщение
              </p>
              <div className="relative">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[0.9rem] text-ink-muted">@</span>
                <input
                  ref={dmInputRef}
                  autoFocus
                  type="text"
                  value={dmUsername}
                  onChange={(e) => {
                    setDmUsername(e.target.value.toLowerCase().replace(/^@/, ""));
                    setDmError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setNewChatOpen(false);
                    }
                  }}
                  placeholder="имя пользователя"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="w-full rounded-[10px] bg-ink/5 py-2 pr-3 text-base outline-none placeholder:text-ink-muted focus:bg-ink/8"
                  style={{ paddingLeft: "1.6rem" }}
                />
              </div>
              {dmSuggestions.length > 0 && (
                <div className="-mx-3 mt-1 max-h-60 overflow-y-auto">
                  {dmSuggestions.map((person) => (
                    <PersonRow
                      key={person.username}
                      person={person}
                      busy={dmBusy}
                      onPick={(username) =>
                        void startDm(username).then((error) => error && setDmError(error))
                      }
                    />
                  ))}
                </div>
              )}
              <div className="mt-1.5 h-4 px-1">
                {dmError && (
                  <p role="alert" className="text-[0.75rem] text-danger">
                    {dmError}
                  </p>
                )}
              </div>
              <button
                type="submit"
                disabled={dmBusy || !dmUsername.trim()}
                className="press w-full rounded-[10px] bg-btn px-3 py-2 text-[0.85rem] font-medium text-white disabled:opacity-40"
              >
                {dmBusy ? "Открываем…" : "Начать чат"}
              </button>
            </form>
          ) : (
            <form onSubmit={handleCreateGroup} noValidate>
              <p className="mb-2 px-1 text-[0.8rem] text-ink-muted">
                Название и участники через запятую
              </p>
              <input
                autoFocus
                type="text"
                value={groupTitle}
                onChange={(e) => {
                  setGroupTitle(e.target.value);
                  setDmError(null);
                }}
                placeholder="Название группы"
                maxLength={60}
                className="w-full rounded-[10px] bg-ink/5 px-3 py-2 text-base outline-none placeholder:text-ink-muted focus:bg-ink/8"
              />
              <div className="relative mt-1.5">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[0.9rem] text-ink-muted">@</span>
                <input
                  type="text"
                  value={groupMembers}
                  onChange={(e) => {
                    setGroupMembers(e.target.value.toLowerCase());
                    setDmError(null);
                  }}
                  placeholder="username1, username2"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  className="w-full rounded-[10px] bg-ink/5 py-2 pr-3 text-base outline-none placeholder:text-ink-muted focus:bg-ink/8"
                  style={{ paddingLeft: "1.6rem" }}
                />
              </div>
              <div className="mt-1.5 h-4 px-1">
                {dmError && (
                  <p role="alert" className="text-[0.75rem] text-danger">
                    {dmError}
                  </p>
                )}
              </div>
              <button
                type="submit"
                disabled={dmBusy || !groupTitle.trim()}
                className="press w-full rounded-[10px] bg-btn px-3 py-2 text-[0.85rem] font-medium text-white disabled:opacity-40"
              >
                {dmBusy ? "Создаём…" : "Создать группу"}
              </button>
            </form>
          )}
        </div>
      </>
    );
  }

  // Для разметки: чат под открытым меню и текущая плашка закреплённого.
  const menuChat = chatMenu ? chats.find((c) => c.id === chatMenu.chatId) ?? null : null;
  const pinPosition = pinnedMessages.length > 0 ? pinnedIndex % pinnedMessages.length : 0;
  const currentPin = pinnedMessages[pinPosition] ?? null;

  return (
    <div
      className="fixed inset-x-0 flex overflow-hidden bg-card"
      style={{ top: "var(--app-top, 0px)", height: "var(--app-height, 100dvh)" }}
    >
      <IOSNotifications
        items={notifs}
        onOpen={openChat}
        onDismiss={dismissNotif}
      />
      {popupUser && (
        <ProfilePopup
          username={popupUser}
          onClose={() => setPopupUser(null)}
          onWrite={(chatId) => {
            setPopupUser(null);
            void refreshChats();
            openChat(chatId);
          }}
        />
      )}
      {settingsOpen && <SettingsPopup onClose={() => setSettingsOpen(false)} />}
      {contactsOpen && (
        <ContactsPopup
          onClose={() => setContactsOpen(false)}
          onWrite={async (username) => {
            const error = await startDm(username);
            if (!error) setContactsOpen(false);
            return error;
          }}
        />
      )}
      {groupInfoOpen && currentChat && (
        <GroupInfoPopup
          chatId={currentChat.id}
          onClose={() => setGroupInfoOpen(false)}
          onUpdated={() => void refreshChats()}
          onLeft={() => {
            void refreshChats();
            openChat(null);
          }}
        />
      )}
      {/* Выбор чата для пересылки сообщения */}
      {forwarding && (
        <div className="viewport-fixed z-50 flex items-center justify-center p-6">
          <button
            type="button"
            aria-label="Отменить пересылку"
            onClick={() => setForwarding(null)}
            className="popup-backdrop absolute inset-0 cursor-default bg-ink/25 backdrop-blur-sm"
          />
          <div className="popup-enter relative flex max-h-full w-full max-w-[21rem] flex-col rounded-[24px] bg-card p-4 shadow-[0_24px_80px_rgba(16,20,24,0.28)] ring-1 ring-ink/8">
            <h2 className="mb-1 px-1 font-display text-[1.05rem] font-semibold tracking-[-0.02em]">
              Переслать в…
            </h2>
            <p className="mb-2 truncate px-1 text-[0.78rem] text-ink-muted">
              {forwarding.text || forwarding.attachment?.name || "вложение"}
            </p>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {chats
                .filter((c) => c.id !== selectedChat)
                .map((chat) => (
                  <button
                    key={chat.id}
                    onClick={() => void handleSendForward(chat.id)}
                    className="flex w-full items-center gap-3 rounded-[12px] px-2 py-2 text-left hover:bg-ink/5"
                  >
                    <Avatar
                      username={chat.name}
                      avatar={chat.avatar}
                      emoji={chat.emoji}
                      color={chat.color}
                      gradient={chat.gradient}
                      size={36}
                    />
                    <span className="min-w-0 flex-1 truncate text-[0.9rem]">
                      {displayName(chat.name, chat.fullName)}
                    </span>
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}
      {/* «Поделиться → Kilin»: выбор чата для присланного из другого приложения */}
      {sharing && (
        <div className="viewport-fixed z-50 flex items-center justify-center p-6">
          <button
            type="button"
            aria-label="Не отправлять"
            onClick={() => setSharing(null)}
            className="popup-backdrop absolute inset-0 cursor-default bg-ink/25 backdrop-blur-sm"
          />
          <div className="popup-enter relative flex max-h-full w-full max-w-[21rem] flex-col rounded-[24px] bg-card p-4 shadow-[0_24px_80px_rgba(16,20,24,0.28)] ring-1 ring-ink/8">
            <h2 className="mb-1 px-1 font-display text-[1.05rem] font-semibold tracking-[-0.02em]">
              Отправить в…
            </h2>
            <p className="mb-2 truncate px-1 text-[0.78rem] text-ink-muted">
              {sharing.file ? sharing.file.name : sharing.text || "пусто"}
            </p>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {chats.map((chat) => (
                <button
                  key={chat.id}
                  onClick={() => setShareTarget(chat.id)}
                  className="flex w-full items-center gap-3 rounded-[12px] px-2 py-2 text-left hover:bg-ink/5"
                >
                  <Avatar
                    username={chat.name}
                    avatar={chat.avatar}
                    emoji={chat.emoji}
                    color={chat.color}
                    gradient={chat.gradient}
                    size={36}
                  />
                  <span className="min-w-0 flex-1 truncate text-[0.9rem]">{displayName(chat.name, chat.fullName)}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {folderEditor && (
        <FolderEditor
          folders={folders}
          chats={chats.filter((c) => c.kind !== "dm" || c.lastMessage || isSupportUsername(c.name))}
          initialFolderId={folderEditor.folderId}
          onSave={saveFolders}
          onClose={() => setFolderEditor(null)}
        />
      )}
      {schedulePickerOpen && (
        <SchedulePicker
          onClose={() => setSchedulePickerOpen(false)}
          onPick={(sendAt) => {
            setSchedulePickerOpen(false);
            void submitComposer(sendAt);
          }}
        />
      )}
      {/* Меню чата в списке: закрепить и разложить по папкам */}
      {chatMenu && menuChat && (
            <>
              <button
                aria-hidden
                tabIndex={-1}
                className="fixed inset-0 z-40 cursor-default"
                onClick={() => setChatMenu(null)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setChatMenu(null);
                }}
              />
              <div
                role="menu"
                className="popup-enter fixed z-50 w-[15rem] rounded-[14px] bg-card p-1.5 shadow-[0_8px_30px_rgba(16,20,24,0.16)] ring-1 ring-ink/8"
                style={{ left: chatMenu.left, top: chatMenu.top }}
              >
                <button
                  role="menuitem"
                  onClick={() => void toggleChatPin(menuChat)}
                  className="flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left text-[0.85rem] hover:bg-ink/5"
                >
                  <PinIcon size={17} className="text-ink-muted" />
                  {menuChat.pinned ? "Открепить" : "Закрепить вверху"}
                </button>
                <div className="mt-1 border-t border-ink/8 pt-1">
                  {folders.map((folder) => {
                    const inFolder = folder.chatIds.includes(menuChat.id);
                    return (
                      <button
                        key={folder.id}
                        role="menuitemcheckbox"
                        aria-checked={inFolder}
                        onClick={() => void toggleChatInFolder(folder.id, menuChat.id)}
                        className="flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left text-[0.85rem] hover:bg-ink/5"
                      >
                        <span className="flex w-[17px] justify-center">{folder.emoji ?? <FolderIcon size={17} />}</span>
                        <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                        {inFolder && <CheckIcon size={16} className="text-blue-deep" />}
                      </button>
                    );
                  })}
                  <button
                    role="menuitem"
                    onClick={() => {
                      setChatMenu(null);
                      setFolderEditor({ folderId: null });
                    }}
                    className="flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left text-[0.85rem] text-ink-muted hover:bg-ink/5"
                  >
                    <FolderIcon size={17} />
                    {folders.length === 0 ? "Создать папку…" : "Настроить папки…"}
                  </button>
                </div>
              </div>
            </>
      )}
      {/* Экран звонка поверх всего */}
      {(() => {
        // Входящий из чата, которого ещё нет в списке, не должен получить
        // имя открытого сейчас чата — тогда уж «Абонент».
        const callChat =
          chats.find((c) => c.id === callChatId) ??
          (callChatId === null || callChatId === currentChat?.id ? currentChat : undefined);
        return (
          <CallOverlay
            phase={callPhase}
            peerName={callChat ? displayName(callChat.name, callChat.fullName) : "Абонент"}
            peerAvatar={{
              avatar: callChat?.avatar ?? null,
              emoji: callChat?.emoji ?? null,
              color: callChat?.color ?? null,
              gradient: callChat?.gradient ?? null,
            }}
            muted={callMuted}
            seconds={callSeconds}
            note={callNote}
            quality={callQuality}
            minimized={callMinimized}
            onToggleMute={toggleCallMute}
            onAccept={() => void acceptIncomingCall()}
            onDecline={declineIncomingCall}
            onEnd={hangUpCall}
            onMinimize={() => setCallMinimized(true)}
            onExpand={() => setCallMinimized(false)}
          />
        );
      })()}
      {/* Sidebar — на мобильном виден, пока не выбран чат */}
      <aside
        className={`${
          selectedChat ? "hidden md:flex" : "flex"
        } w-full flex-col border-r border-line/50 md:flex md:w-[22rem]`}
      >
        {/* Sidebar header. Окно «Новый чат» раскрывается прямо под кнопкой. */}
        <div className="relative flex items-center justify-between px-5 pb-4 pt-[max(1rem,env(safe-area-inset-top))]">
          <h1 className="font-display text-[1.2rem] font-semibold tracking-[-0.02em]">Kilin</h1>
          <button
            aria-label="Новый чат"
            title="Новый чат"
            aria-expanded={newChatOpen}
            onClick={() => {
              setNewChatOpen((v) => !v);
              setDmError(null);
            }}
            className={`press flex size-8 items-center justify-center rounded-full transition-colors hover:bg-ink/8 hover:text-ink ${
              newChatOpen ? "bg-ink/8 text-ink" : "text-ink-muted"
            }`}
          >
            <ComposeIcon size={20} />
          </button>
          {newChatOpen && renderNewChat()}
        </div>

        {/* Search */}
        <div className="relative px-3 pb-3">
          <SearchIcon
            size={18}
            className="pointer-events-none absolute left-6 top-[1.1rem] -translate-y-1/2 text-ink-muted"
          />
          <input
            ref={searchInputRef}
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSearchError(null);
            }}
            onKeyDown={handleSearchKey}
            placeholder="Поиск чатов и людей"
            aria-label="Поиск чатов и людей"
            className="search-field w-full rounded-full bg-ink/5 py-2 pl-10 pr-10 text-base outline-none placeholder:text-ink-muted focus:bg-ink/8"
          />
          {query && (
            <button
              type="button"
              aria-label="Очистить поиск"
              onClick={() => {
                setQuery("");
                searchInputRef.current?.focus();
              }}
              className="press absolute right-4 top-[1.1rem] flex size-7 -translate-y-1/2 items-center justify-center rounded-full text-ink-muted hover:bg-ink/8 hover:text-ink"
            >
              <CloseIcon size={15} strokeWidth={2} />
            </button>
          )}
        </div>

        {/* Быстрые фильтры и папки. Во время поиска прячем: ищем по всем чатам. */}
        {!query.trim() && (
          <div className="flex items-center gap-1 pb-2 pl-3 pr-2">
          <div className="no-scrollbar flex min-w-0 flex-1 gap-1.5 overflow-x-auto" role="tablist" aria-label="Папки чатов">
            {(
              [
                { id: "all", label: "Все" },
                { id: "unread", label: "Непрочитанные" },
                { id: "dm", label: "Личные" },
                { id: "group", label: "Группы" },
                ...folders.map((f) => ({ id: `folder:${f.id}`, label: `${f.emoji ? f.emoji + " " : ""}${f.name}` })),
              ] as { id: ChatFilter; label: string }[]
            ).map((tab) => {
              const count =
                tab.id === "unread"
                  ? chats.filter((c) => c.unread > 0 && !c.muted).length
                  : tab.id.startsWith("folder:")
                    ? chats.filter(
                        (c) => c.unread > 0 && !c.muted && folders.find((f) => `folder:${f.id}` === tab.id)?.chatIds.includes(c.id),
                      ).length
                    : 0;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={chatFilter === tab.id}
                  onClick={() => setChatFilter(tab.id)}
                  onContextMenu={(e) => {
                    if (!tab.id.startsWith("folder:")) return;
                    e.preventDefault();
                    setFolderEditor({ folderId: tab.id.slice("folder:".length) });
                  }}
                  className={`press flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-[0.8rem] font-medium transition-colors ${
                    chatFilter === tab.id ? "bg-btn text-white" : "bg-ink/5 text-ink-muted hover:bg-ink/8 hover:text-ink"
                  }`}
                >
                  {tab.label}
                  {count > 0 && (
                    <span
                      className={`rounded-full px-1.5 text-[0.7rem] tabular-nums ${
                        chatFilter === tab.id ? "bg-white/25" : "bg-blue text-white"
                      }`}
                    >
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
            <button
              type="button"
              aria-label="Настроить папки"
              title="Папки чатов"
              onClick={() => setFolderEditor({ folderId: activeFolder?.id ?? null })}
              className="press flex size-7 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-ink/8 hover:text-ink"
            >
              <FolderIcon size={17} />
            </button>
          </div>
        )}

        {/* Chat list */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-2">
          {searchError && (
            <p role="alert" className="flex items-center gap-1 px-4 pb-2 text-[0.8rem] text-danger">
              <AlertIcon size={14} className="shrink-0" />
              {searchError}
            </p>
          )}
          {query.trim() && visibleChats.length > 0 && (
            <p className="px-4 pb-1 pt-1 text-[0.8rem] font-medium text-ink-muted">Чаты</p>
          )}
          {visibleChats.length === 0 && query.trim() && newPeople.length === 0 && !peopleLoading ? (
            <div className="flex flex-col items-center px-6 py-10 text-center">
              <NothingFoundIllustration />
              <p className="mt-4 text-[0.85rem] text-ink-muted">
                По «{query.trim()}» никого нет
              </p>
              {normalizeUsernameQuery(query).length < 2 && (
                <p className="mt-1 text-[0.8rem] text-ink-muted">Людей ищем от двух букв имени</p>
              )}
            </div>
          ) : (
            visibleChats.map((chat) => (
              <button
                key={chat.id}
                onClick={() => {
                  if (chatLongPressRef.current.fired) return;
                  openChat(chat.id);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openChatMenu(chat.id, e.clientX, e.clientY);
                }}
                onPointerDown={(e) => chatRowPointerDown(e, chat.id)}
                onPointerMove={chatRowPointerMove}
                onPointerUp={chatRowPointerUp}
                onPointerCancel={chatRowPointerUp}
                className={`flex w-full items-start gap-3 rounded-full px-4 py-2.5 text-left transition-colors ${
                  selectedChat === chat.id ? "bg-ink/8" : "hover:bg-ink/3"
                }`}
              >
                {/* Avatar */}
                <Avatar
                  username={chat.name}
                  avatar={chat.avatar}
                  emoji={chat.emoji}
                  color={chat.color}
                  gradient={chat.gradient}
                  size={48}
                  className="mt-0.5"
                />

                {/* Content */}
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1">
                      {chat.kind === "group" && (
                        <UsersIcon size={15} strokeWidth={2} className="shrink-0 text-ink-muted" label="Группа" />
                      )}
                      <span className="truncate font-medium">{displayName(chat.name, chat.fullName)}</span>
                      {chat.kind !== "group" && isSupportUsername(chat.name) && (
                        <VerifiedBadge size={13} />
                      )}
                      {chat.stranger && (
                        <span className="shrink-0 rounded-full bg-ink/6 px-1.5 text-[0.7rem] font-medium leading-[1.1rem] text-ink-muted">
                          незнакомый
                        </span>
                      )}
                    </span>
                    <span className="shrink-0 text-[0.75rem] text-ink-muted">
                      {chat.lastMessage ? formatListTime(chat.lastMessage.timestamp) : ""}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center justify-between gap-2">
                    <p
                      className={`flex min-w-0 items-center gap-1 text-[0.85rem] ${
                        chat.typing.length > 0 ? "text-blue-deep" : "text-ink-muted"
                      }`}
                    >
                      {chat.typing.length > 0 ? (
                        <span className="truncate">{typingLabel(chat.typing)}</span>
                      ) : chat.lastMessage ? (
                        <>
                          {chat.lastMessage.isOwn && chat.kind !== "saved" && (
                            <MessageStatusIcon
                              status={chat.lastMessage.read ? "read" : "sent"}
                              className={chat.lastMessage.read ? "text-blue" : ""}
                            />
                          )}
                          {chat.lastMessage.attachment && (
                            <AttachmentKindIcon kind={chat.lastMessage.attachment} />
                          )}
                          <span className="truncate">{chat.lastMessage.text}</span>
                        </>
                      ) : (
                        <span className="truncate">Нет сообщений</span>
                      )}
                    </p>
                    {chat.muted && chat.unread > 0 ? (
                      <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-ink-muted px-1.5 text-[0.7rem] font-medium tabular-nums text-card">
                        {unreadLabel(chat.unread)}
                      </span>
                    ) : chat.unread > 0 ? (
                      <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-blue px-1.5 text-[0.7rem] font-medium tabular-nums text-white">
                        {unreadLabel(chat.unread)}
                      </span>
                    ) : chat.muted ? (
                      <BellOffIcon size={16} className="shrink-0 text-ink-muted" label="Уведомления отключены" />
                    ) : chat.pinned ? (
                      <PinIcon size={15} className="shrink-0 text-ink-muted" label="Закреплён" />
                    ) : null}
                  </div>
                </div>
              </button>
            ))
          )}
          {/* Люди из поиска: нажатие открывает личный чат */}
          {query.trim() && (newPeople.length > 0 || (peopleLoading && visibleChats.length === 0)) && (
            <div className="pb-2">
              <p className="px-4 pb-1 pt-3 text-[0.8rem] font-medium text-ink-muted">Люди</p>
              {newPeople.length === 0 ? (
                <p className="px-4 py-2 text-[0.85rem] text-ink-muted">Ищем…</p>
              ) : (
                newPeople.map((person) => (
                  <PersonRow
                    key={person.username}
                    person={person}
                    busy={dmBusy}
                    onPick={(username) => void pickPerson(username)}
                  />
                ))
              )}
            </div>
          )}
          {/* Своих чатов ещё нет — «Избранное» и поддержка есть у всех, их не считаем */}
          {!query.trim() && chatFilter !== "all" && visibleChats.length === 0 && (
            <div className="flex flex-col items-center px-6 pb-10 pt-8 text-center">
              <p className="text-[0.9rem] font-medium">
                {chatFilter === "unread" ? "Всё прочитано" : "Здесь пока пусто"}
              </p>
              <p className="mt-1 text-[0.85rem] leading-relaxed text-ink-muted">
                {activeFolder
                  ? "Добавьте чаты в папку — правый клик или долгое нажатие по чату в списке"
                  : chatFilter === "unread"
                    ? "Новые сообщения появятся здесь"
                    : "Таких чатов пока нет"}
              </p>
            </div>
          )}
          {!query.trim() && chatFilter === "all" && visibleChats.every((c) => c.kind === "saved" || (c.kind === "dm" && isSupportUsername(c.name))) && (
            <div className="flex flex-col items-center px-6 pb-10 pt-8 text-center">
              <EmptyChatsIllustration />
              <p className="mt-4 text-[0.95rem] font-medium">Пока нет чатов</p>
              <p className="mt-1 text-[0.85rem] leading-relaxed text-ink-muted">
                Найдите собеседника по имени в поиске выше или нажмите{" "}
                <ComposeIcon size={16} className="inline-block -translate-y-px align-middle" />, чтобы
                создать группу
              </p>
            </div>
          )}
        </div>

        {/* Profile */}
        <div className="relative px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3">
          {profileOpen && (
            <>
              <button
                aria-hidden
                tabIndex={-1}
                className="fixed inset-0 z-10 cursor-default"
                onClick={() => setProfileOpen(false)}
              />
              <div className="absolute bottom-full left-3 right-3 z-20 mb-2 rounded-[16px] bg-card p-2 shadow-[0_8px_30px_rgba(16,20,24,0.12)] ring-1 ring-ink/8">
                <button
                  onClick={() => openProfile(me.username)}
                  className="flex w-full items-center gap-3 rounded-[10px] px-2 py-2 text-left hover:bg-ink/5"
                >
                  <Avatar
                    username={me.username}
                    avatar={me.avatar}
                    emoji={me.emoji}
                    color={me.color}
                    gradient={me.gradient}
                    size={36}
                  />
                  <div className="min-w-0">
                    <p className="truncate text-[0.9rem] font-medium">{me.fullName ?? me.username}</p>
                    <p className="truncate text-[0.75rem] text-ink-muted">в сети</p>
                  </div>
                </button>
                <button
                  onClick={() => openProfile(me.username)}
                  className="mt-1 flex w-full items-center gap-2.5 rounded-[10px] px-2 py-2 text-left text-[0.85rem] hover:bg-ink/5"
                >
                  <UserIcon size={18} className="text-ink-muted" />
                  Мой профиль
                </button>
                <button
                  onClick={() => {
                    setProfileOpen(false);
                    setContactsOpen(true);
                  }}
                  className="mt-1 flex w-full items-center gap-2.5 rounded-[10px] px-2 py-2 text-left text-[0.85rem] hover:bg-ink/5"
                >
                  <ContactsIcon size={18} className="text-ink-muted" />
                  Контакты
                </button>
                <button
                  onClick={() => {
                    setProfileOpen(false);
                    setSettingsOpen(true);
                  }}
                  className="mt-1 flex w-full items-center gap-2.5 rounded-[10px] px-2 py-2 text-left text-[0.85rem] hover:bg-ink/5"
                >
                  <SettingsIcon size={18} className="text-ink-muted" />
                  Настройки
                </button>
                <button
                  onClick={handleLogout}
                  className="flex w-full items-center gap-2.5 rounded-[10px] px-2 py-2 text-left text-[0.85rem] text-danger hover:bg-danger/8"
                >
                  <LogoutIcon size={18} />
                  Выйти из аккаунта
                </button>
              </div>
            </>
          )}
          <button
            onClick={() => setProfileOpen((v) => !v)}
            className={`flex w-full items-center gap-3 rounded-[14px] px-3 py-2 text-left transition-colors ${
              profileOpen ? "bg-ink/8" : "hover:bg-ink/3"
            }`}
          >
            <Avatar
                    username={me.username}
                    avatar={me.avatar}
                    emoji={me.emoji}
                    color={me.color}
                    gradient={me.gradient}
                    size={36}
                  />
            <span className="truncate text-[0.9rem] font-medium">{me.fullName ?? me.username}</span>
          </button>
        </div>
      </aside>

      {/* Main chat area — на мобильном тянется пальцем вправо (сворачивание чата) */}
      <main
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        ref={mainRef}
        className={`${
          selectedChat ? "flex" : "hidden md:flex"
        } relative flex-1 flex-col bg-page`}
      >
        {/* Шапка чата: плоская полупрозрачная панель, лента скроллится под ней */}
        <header className="pointer-events-none absolute inset-x-0 top-0 z-10">
          <div
            className={`px-4 pb-3 pt-[max(0.75rem,env(safe-area-inset-top))] md:px-6 ${
              currentChat ? "pointer-events-auto border-b border-line bg-card/90 backdrop-blur-md" : ""
            }`}
          >
            <div className="pointer-events-auto flex items-center gap-3">
              {currentChat && (
                <>
                  <button
                    aria-label="Назад к чатам"
                    onClick={() => openChat(null)}
                    className="-ml-2 flex size-8 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-ink/8 hover:text-ink md:hidden"
                  >
                    <ArrowLeftIcon size={22} />
                  </button>
                  {/* Аватар и имя: у группы — карточка группы, у личного — профиль,
                      у «Избранного» открывать нечего */}
                  <button
                    onClick={() => {
                      if (currentChat.kind === "group") setGroupInfoOpen(true);
                      else if (currentChat.kind === "dm") openProfile(currentChat.name);
                    }}
                    disabled={currentChat.kind === "saved"}
                    className={`group/head flex min-w-0 flex-1 items-center gap-3 rounded-full p-1 -m-1 transition-colors ${
                      currentChat.kind === "saved" ? "cursor-default" : "hover:bg-ink/5"
                    }`}
                    title={
                      currentChat.kind === "group"
                        ? "О группе"
                        : currentChat.kind === "dm"
                          ? "Открыть профиль"
                          : undefined
                    }
                  >
                <Avatar
                  username={currentChat.name}
                  avatar={currentChat.avatar}
                  emoji={currentChat.emoji}
                  color={currentChat.color}
                  gradient={currentChat.gradient}
                  size={40}
                />
                <div className="min-w-0 text-left">
                  <h2 className="flex items-center gap-1.5 truncate font-display text-[1.05rem] font-semibold leading-tight group-enabled/head:hover:underline">
                    <span className="truncate">{displayName(currentChat.name, currentChat.fullName)}</span>
                    {currentChat.kind !== "group" && isSupportUsername(currentChat.name) && (
                      <VerifiedBadge size={15} />
                    )}
                  </h2>
                  <p className={`truncate text-[0.75rem] ${typingUsers.length > 0 ? "text-blue-deep" : "text-ink-muted"}`}>
                    {typingUsers.length > 0
                      ? typingLabel(typingUsers)
                      : currentChat.kind === "group"
                        ? participantsLabel(currentChat.membersCount)
                        : currentChat.kind === "saved"
                          ? "заметки для себя"
                          : currentChat.online
                          ? "в сети"
                          : formatLastSeen(currentChat.lastSeenAt)}
                  </p>
                </div>
              </button>
                  {/* Поиск по сообщениям чата */}
                  <button
                    type="button"
                    aria-label="Поиск в чате"
                    title="Поиск в чате"
                    onClick={() => {
                      setChatSearchOpen((v) => !v);
                      setChatSearchQuery("");
                    }}
                    className={`press flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-ink/8 hover:text-ink ${
                      chatSearchOpen ? "bg-ink/8 text-ink" : "text-ink-muted"
                    }`}
                  >
                    <SearchIcon size={20} />
                  </button>
                  {/* Мьют уведомлений чата. «Избранное» и так молчит. */}
                  {currentChat.kind !== "saved" && (
                  <button
                    type="button"
                    aria-label={currentChat.muted ? "Включить уведомления" : "Отключить уведомления"}
                    title={currentChat.muted ? "Включить уведомления" : "Отключить уведомления"}
                    onClick={() => void toggleMute()}
                    className={`press flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-ink/8 ${
                      currentChat.muted ? "text-ink" : "text-ink-muted hover:text-ink"
                    }`}
                  >
                    {currentChat.muted ? (
                      <BellOffIcon size={20} />
                    ) : (
                      <BellIcon size={20} />
                    )}
                  </button>
                  )}
                  {/* Позвонить — только в личных чатах */}
                  {currentChat.kind === "dm" && (
                    <button
                      type="button"
                      aria-label="Позвонить"
                      title="Позвонить"
                      onClick={() => void startOutgoingCall()}
                      disabled={callPhase !== "idle"}
                      className="press flex size-9 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-ink/8 hover:text-ink disabled:opacity-40"
                    >
                      <PhoneIcon size={20} />
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </header>

        {/* Закреплённые сообщения: нажатие — к сообщению и дальше по кругу */}
        {currentChat && !chatSearchOpen && currentPin && (
            <div className="absolute inset-x-0 top-[var(--chat-head)] z-10 flex items-center gap-2 border-b border-line bg-card/90 px-4 py-1.5 backdrop-blur-md md:px-6">
              <button
                type="button"
                onClick={() => {
                  jumpToMessage(currentPin.id);
                  setPinnedIndex((i) => (i + 1) % pinnedMessages.length);
                }}
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                title="Перейти к сообщению"
              >
                <span className="flex h-8 w-[3px] shrink-0 flex-col gap-0.5">
                  {pinnedMessages.length > 1 ? (
                    pinnedMessages.slice(0, 4).map((p, i) => (
                      <span
                        key={p.id}
                        className={`flex-1 rounded-full ${i === Math.min(pinPosition, 3) ? "bg-blue" : "bg-blue/30"}`}
                      />
                    ))
                  ) : (
                    <span className="flex-1 rounded-full bg-blue" />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[0.75rem] font-medium text-blue-deep">
                    {pinnedMessages.length > 1
                      ? `Закреплённое ${pinPosition + 1} из ${pinnedMessages.length}`
                      : "Закреплённое сообщение"}
                  </span>
                  <span className="flex items-center gap-1 text-[0.8125rem] text-ink">
                    {currentPin.attachment && <AttachmentKindIcon kind={currentPin.attachment} size={14} />}
                    <span className="truncate">{currentPin.text}</span>
                  </span>
                </span>
              </button>
              <button
                type="button"
                aria-label="Открепить"
                title="Открепить"
                onClick={() => {
                  const target = currentMessages.find((m) => m.id === currentPin.id);
                  if (target) void toggleMessagePin(target, false);
                }}
                className="press flex size-8 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-ink/8 hover:text-ink"
              >
                <CloseIcon size={16} strokeWidth={2} />
              </button>
            </div>
        )}

        {/* Поле поиска по сообщениям открытого чата */}
        {currentChat && chatSearchOpen && (
          <div className="absolute inset-x-0 top-[calc(var(--chat-head)_+_0.5rem)] z-10 px-4 md:px-6">
            <input
              autoFocus
              type="search"
              value={chatSearchQuery}
              onChange={(e) => setChatSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault(); // чат не закрываем, только поиск
                  setChatSearchOpen(false);
                  setChatSearchQuery("");
                }
              }}
              placeholder="Поиск по сообщениям"
              // 16px: шрифт меньше заставляет iOS приближать страницу при фокусе.
              className="w-full rounded-full bg-card px-4 py-2 text-base ring-1 ring-line outline-none focus:ring-ink/30"
            />
          </div>
        )}

        {/* Messages area */}
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className={`flex-1 overflow-y-auto overscroll-contain px-3 pb-3 md:px-6 ${
            chatSearchOpen
              ? "pt-[calc(var(--chat-head)_+_3.75rem)]"
              : pinnedMessages.length > 0
                ? "pt-[calc(var(--chat-head)_+_4rem)]"
                : "pt-[calc(var(--chat-head)_+_1rem)]"
          }`}
        >
          <div className="mx-auto max-w-[45rem]">
            {!currentChat ? (
              <div className="flex flex-col items-center pt-[18vh] text-center">
                <PickChatIllustration />
                <p className="mt-4 text-[0.95rem] font-medium">Выберите чат слева</p>
                <p className="mt-1 text-[0.85rem] text-ink-muted">
                  или начните новый —{" "}
                  <ComposeIcon size={16} className="inline-block -translate-y-px align-middle" /> над списком
                </p>
              </div>
            ) : searchResults ? (
              <div className="space-y-1">
                {searchResults.length === 0 ? (
                  <div className="flex flex-col items-center py-8 text-center">
                    <NothingFoundIllustration />
                    <p className="mt-4 text-[0.85rem] text-ink-muted">
                      По «{chatSearchQuery.trim()}» ничего не найдено
                    </p>
                  </div>
                ) : (
                  searchResults.map((msg) => (
                    <button
                      key={msg.id}
                      onClick={() => {
                        // Закрываем выдачу, иначе лента под ней не видна.
                        setChatSearchOpen(false);
                        setChatSearchQuery("");
                        requestAnimationFrame(() => jumpToMessage(msg.id));
                      }}
                      className="block w-full rounded-[12px] px-3 py-2 text-left transition-colors hover:bg-ink/5"
                    >
                      <span className="flex items-baseline justify-between gap-2 text-[0.7rem] text-ink-muted">
                        <span>{msg.isOwn ? "Вы" : displayName(msg.sender)}</span>
                        <span>{formatMessageTime(msg.timestamp)}</span>
                      </span>
                      <span className="mt-0.5 flex items-center gap-1 text-[0.85rem]">
                        {msg.attachment && <AttachmentKindIcon kind={msg.attachment} size={14} className="text-ink-muted" />}
                        <span className="truncate">{msg.text}</span>
                      </span>
                    </button>
                  ))
                )}
              </div>
            ) : groupedMessages.length === 0 && currentChat.kind === "saved" ? (
              <div className="flex flex-col items-center pt-[14vh] text-center">
                <SayHelloIllustration />
                <p className="mt-4 text-[0.95rem] font-medium">Ваше избранное</p>
                <p className="mt-1 max-w-[20rem] text-[0.85rem] leading-relaxed text-ink-muted">
                  Пишите сюда заметки и сохраняйте нужные сообщения из других чатов —
                  в меню сообщения есть «В избранное». Это видите только вы.
                </p>
              </div>
            ) : groupedMessages.length === 0 ? (
              <div className="flex flex-col items-center pt-[14vh] text-center">
                <SayHelloIllustration />
                <p className="mt-4 text-[0.95rem] font-medium">Здесь пока пусто</p>
                <p className="mt-1 text-[0.85rem] text-ink-muted">Напишите первое сообщение</p>
              </div>
            ) : (
              <div className="space-y-4">
                {groupedMessages.map((group) => (
                  <div key={group.day} className="space-y-1">
                    <div className="flex justify-center pb-1">
                      <span className="rounded-full bg-ink/6 px-2.5 py-0.5 text-[0.75rem] font-medium text-ink-muted">
                        {group.date}
                      </span>
                    </div>
                    {group.messages.map((msg) => {
                      const hasText = msg.text.trim().length > 0;
                      // Дата — в разделителе над группой, в пузыре только время.
                      const metaText = `${msg.edited ? "изменено · " : ""}${formatTime(msg.timestamp)}`;
                      return (
                      <div
                        key={msg.id}
                        id={`msg-${msg.id}`}
                        className={`group flex items-end gap-1.5 ${
                          msg.isOwn ? "justify-end" : "justify-start"
                        }`}
                      >
                        {/* Аватар автора — только в группах, в личке и так ясно, кто пишет */}
                        {!msg.isOwn && currentChat?.kind === "group" && (
                          <Avatar
                            username={msg.sender}
                            avatar={msg.senderAvatar}
                            emoji={msg.senderEmoji}
                            color={msg.senderColor}
                            gradient={msg.senderGradient}
                            size={28}
                          />
                        )}
                        {/* Пузырь с реакциями */}
                        <div
                          className={`flex max-w-[min(75%,27rem)] flex-col ${
                            msg.isOwn ? "items-end" : "items-start"
                          }`}
                        >
                          <div
                            onPointerDown={(e) => bubblePointerDown(e, msg.id)}
                            onPointerMove={bubblePointerMove}
                            onPointerUp={bubblePointerUp}
                            onPointerCancel={cancelLongPress}
                            onClickCapture={bubbleClickCapture}
                            onContextMenu={(e) => {
                              // Долгий тап на Android и правый клик мыши открывают
                              // наше меню. Если выделен текст — оставляем системное
                              // меню, чтобы его можно было скопировать.
                              if (window.getSelection()?.toString()) return;
                              e.preventDefault();
                              showMenu(msg.id);
                            }}
                            className={`bubble relative w-fit max-w-full rounded-[18px] px-3 py-1.5 transition-transform ${
                              menuFor === msg.id ? "max-md:scale-[0.97]" : ""
                            } ${
                              msg.isOwn
                                ? "bubble-own rounded-br-[6px] bg-blue text-white"
                                : "rounded-bl-[6px] bg-bubble-in text-ink"
                            } ${searchHighlight === msg.id ? "ring-2 ring-blue ring-offset-2 ring-offset-page" : ""}`}
                            // Невидимая копия времени в конце последней строки
                            // резервирует под него место (globals.css, .bubble).
                            style={hasText ? ({ "--meta": JSON.stringify(metaText) } as React.CSSProperties) : undefined}
                          >
                            {/* В группах подписываем автора у чужих пузырей */}
                            {!msg.isOwn && currentChat?.kind === "group" && (
                              <span className="block text-[0.8125rem] font-semibold leading-snug text-blue-deep">
                                {displayName(msg.sender)}
                              </span>
                            )}
                            {msg.forwardedFrom && (
                              <span
                                className={`flex items-center gap-1 text-[0.8125rem] leading-snug ${
                                  msg.isOwn ? "text-white/75" : "text-ink-muted"
                                }`}
                              >
                                <ForwardIcon size={14} className="shrink-0" />
                                <span className="truncate">Переслано от @{msg.forwardedFrom}</span>
                              </span>
                            )}
                            {msg.reply && (
                              <button
                                onClick={() => {
                                  const target = msg.reply;
                                  if (target) scrollToMessage(target.id);
                                }}
                                className={`my-1 block w-full max-w-full rounded-[6px] border-l-[3px] px-2 py-0.5 text-left text-[0.8125rem] leading-snug ${
                                  msg.isOwn
                                    ? "border-white/70 bg-white/15 text-white"
                                    : "border-blue bg-blue/8 text-ink"
                                }`}
                              >
                                <span className={`block font-medium ${msg.isOwn ? "" : "text-blue-deep"}`}>
                                  {displayName(msg.reply.sender)}
                                </span>
                                <span className="flex items-center gap-1 opacity-90">
                                  {msg.reply.attachment && (
                                    <AttachmentKindIcon kind={msg.reply.attachment} size={14} />
                                  )}
                                  <span className="truncate">{msg.reply.text}</span>
                                </span>
                              </button>
                            )}
                            {msg.album && msg.album.length > 1 && (
                              <AlbumGrid
                                items={msg.album}
                                onOpen={(index) =>
                                  setLightbox({
                                    items: (msg.album ?? []).flatMap((m) => (m.attachment ? [m.attachment] : [])),
                                    index,
                                  })
                                }
                              />
                            )}
                            {!(msg.album && msg.album.length > 1) && msg.attachment?.kind === "image" && (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={msg.attachment.url}
                                alt={msg.attachment.name}
                                onClick={() => {
                                  const view = msg.attachment;
                                  if (view) setLightbox({ items: [view], index: 0 });
                                }}
                                className="my-1 max-h-64 w-auto cursor-zoom-in rounded-[12px] object-cover"
                              />
                            )}
                            {!(msg.album && msg.album.length > 1) && msg.attachment?.kind === "video" && (
                              <video
                                src={msg.attachment.url}
                                preload="metadata"
                                playsInline
                                controls
                                className="my-1 max-h-64 w-auto rounded-[12px]"
                              />
                            )}
                            {msg.attachment?.kind === "audio" && (
                              <VoiceMessage src={msg.attachment.url} own={msg.isOwn} />
                            )}
                            {msg.attachment?.kind === "audio" && msg.transcript && (
                              <details className="group/tr mb-1 max-w-[18rem] text-[0.8125rem] leading-snug">
                                <summary
                                  className={`flex cursor-pointer list-none items-center gap-1 ${
                                    msg.isOwn ? "text-white/80" : "text-ink-muted"
                                  }`}
                                >
                                  <TextLinesIcon size={14} />
                                  <span className="group-open/tr:hidden">Показать текст</span>
                                  <span className="hidden group-open/tr:inline">Текст голосового</span>
                                </summary>
                                <p className={`mt-0.5 whitespace-pre-wrap ${msg.isOwn ? "text-white" : "text-ink"}`}>
                                  {msg.transcript}
                                </p>
                              </details>
                            )}
                            {hasText && <Markdown text={msg.text} own={msg.isOwn} />}
                            {/* Время и галочки: при тексте — в углу последней строки,
                                как в Telegram; у голого вложения — отдельной строкой. */}
                            <span
                              className={`flex items-center gap-1 text-[0.6875rem] leading-none tabular-nums ${
                                hasText ? "absolute bottom-1.5 right-3" : "mt-1 justify-end"
                              } ${msg.isOwn ? "text-white/70" : "text-ink-muted"}`}
                            >
                              {metaText}
                              {/* В «Избранном» галочки не нужны — только часики, пока летит */}
                              {msg.isOwn && (currentChat?.kind !== "saved" || msg.pending) && (
                                <MessageStatusIcon status={msg.pending ? "sending" : msg.read ? "read" : "sent"} className="-my-0.5" />
                              )}
                            </span>
                          </div>

                          {/* Реакции */}
                          {msg.reactions.length > 0 && (
                            <div className={`mt-1 flex flex-wrap gap-1 ${msg.isOwn ? "justify-end" : "justify-start"}`}>
                              {msg.reactions.map((r) => (
                                <button
                                  key={r.emoji}
                                  onClick={() => toggleReaction(msg.id, r.emoji)}
                                  title={r.mine ? "Убрать реакцию" : "Поставить такую же"}
                                  className={`press flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[0.75rem] ${
                                    r.mine ? "bg-blue/15 text-blue-deep" : "bg-ink/6 text-ink"
                                  }`}
                                >
                                  <span>{r.emoji}</span>
                                  {r.count > 1 && <span className="font-medium">{r.count}</span>}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Кнопка действий */}
                        {/* На телефоне кнопки нет (меню — долгим нажатием), обёртка
                            не занимает места; само меню там fixed снизу экрана. */}
                        <div className="relative shrink-0 max-md:contents">
                          <button
                            aria-label="Действия с сообщением"
                            onClick={() => showMenu((m) => (m === msg.id ? null : msg.id))}
                            className={`press flex size-7 items-center justify-center rounded-full text-ink-muted hover:bg-ink/8 hover:text-ink max-md:hidden md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 ${
                              menuFor === msg.id ? "opacity-100" : ""
                            }`}
                          >
                            <MoreIcon size={18} />
                          </button>

                          {/* Меню: реакции + ответ + копирование.
                              На мобильном — фиксированная панель над полем ввода: absolute-меню
                              у первых сообщений обрезается контейнером скролла. Низ считаем
                              от видимой области (--app-*), чтобы не уйти под клавиатуру. */}
                          {menuFor === msg.id && (
                            <div
                              className={`max-md:fixed max-md:inset-x-3 max-md:top-[calc(var(--app-top,0px)_+_var(--app-height,100dvh)_-_5.5rem_-_var(--safe-bottom))] max-md:-translate-y-full max-md:z-30 max-md:rounded-[16px] w-max max-md:w-auto rounded-[14px] bg-card p-1.5 ring-1 ring-line ${
                                msg.isOwn ? "md:right-0" : "md:left-0"
                              } md:absolute md:bottom-full md:z-20 md:mb-1`}
                            >
                              <div className="flex gap-0.5">
                                {QUICK_EMOJI.map((emoji) => (
                                  <button
                                    key={emoji}
                                    onClick={() => toggleReaction(msg.id, emoji)}
                                    className="press flex size-8 items-center justify-center rounded-full text-[1.05rem] hover:bg-ink/8"
                                  >
                                    {emoji}
                                  </button>
                                ))}
                              </div>
                              <div className="mt-1 border-t border-ink/8 pt-1">
                                <button
                                  onClick={() => {
                                    setReplyTo(msg);
                                    showMenu(null);
                                    requestAnimationFrame(() => textareaRef.current?.focus());
                                  }}
                                  className="flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left text-[0.8rem] hover:bg-ink/5"
                                >
                                  <ReplyIcon size={17} className="text-ink-muted" />
                                  Ответить
                                </button>
                                <button
                                  onClick={() => {
                                    setForwarding(msg);
                                    showMenu(null);
                                  }}
                                  className="flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left text-[0.8rem] hover:bg-ink/5"
                                >
                                  <ForwardIcon size={17} className="text-ink-muted" />
                                  Переслать
                                </button>
                                {savedChat && currentChat?.kind !== "saved" && (
                                  <button
                                    onClick={() => void saveToFavorites(msg)}
                                    className="flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left text-[0.8rem] hover:bg-ink/5"
                                  >
                                    <BookmarkIcon size={17} className="text-ink-muted" />
                                    В избранное
                                  </button>
                                )}
                                {!msg.pending && (
                                  <button
                                    onClick={() =>
                                      void toggleMessagePin(msg, !pinnedMessages.some((p) => p.id === msg.id))
                                    }
                                    className="flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left text-[0.8rem] hover:bg-ink/5"
                                  >
                                    <PinIcon size={17} className="text-ink-muted" />
                                    {pinnedMessages.some((p) => p.id === msg.id) ? "Открепить" : "Закрепить"}
                                  </button>
                                )}
                                {msg.text.trim() && (
                                  <button
                                    onClick={() => copyMessage(msg.text)}
                                    className="flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left text-[0.8rem] hover:bg-ink/5"
                                  >
                                    <CopyIcon size={17} className="text-ink-muted" />
                                    Копировать
                                  </button>
                                )}
                                {msg.isOwn && (
                                  <>
                                    <div className="mt-1 border-t border-ink/8 pt-1">
                                      {/* Без текста править нечего: сервер не примет пустую правку */}
                                      {msg.text.trim() && (
                                      <button
                                        onClick={() => {
                                          setEditing({ id: msg.id, text: msg.text });
                                          setReplyTo(null);
                                          showMenu(null);
                                          // Фокус ставит autoFocus поля правки. Раньше здесь
                                          // фокусировалось обычное поле, и текст уходил новым сообщением.
                                        }}
                                        className="flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left text-[0.8rem] hover:bg-ink/5"
                                      >
                                        <EditIcon size={17} className="text-ink-muted" />
                                        Редактировать
                                      </button>
                                      )}
                                      {confirmDelete && menuFor === msg.id ? (
                                        <div className="flex gap-1 px-1 py-1">
                                          <button
                                            onClick={() => removeMessage(msg.id)}
                                            className="flex-1 rounded-[8px] bg-danger/10 px-2 py-1.5 text-[0.8rem] font-medium text-danger hover:bg-danger/20"
                                          >
                                            Удалить
                                          </button>
                                          <button
                                            onClick={() => setConfirmDelete(false)}
                                            className="flex-1 rounded-[8px] px-2 py-1.5 text-[0.8rem] text-ink-muted hover:bg-ink/5"
                                          >
                                            Отмена
                                          </button>
                                        </div>
                                      ) : (
                                        <button
                                          onClick={() => setConfirmDelete(true)}
                                          className="flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left text-[0.8rem] text-danger hover:bg-danger/8"
                                        >
                                          <TrashIcon size={17} />
                                          Удалить
                                        </button>
                                      )}
                                    </div>
                                  </>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Кнопка «вниз» — появляется, когда ушли от конца переписки */}
          {!atBottom && (
            <button
              type="button"
              aria-label="Прокрутить вниз"
              onClick={() => {
                atBottomRef.current = true;
                setAtBottom(true);
                scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
              }}
              className="press sticky bottom-2 left-full mr-1 flex size-10 items-center justify-center rounded-full bg-card text-ink ring-1 ring-line"
            >
              <ArrowDownIcon size={20} />
            </button>
          )}
        </div>

        {/* Полноэкранный просмотр фото и видео; у альбома — листание */}
        {lightbox && (
          <MediaLightbox
            items={lightbox.items}
            index={lightbox.index}
            onIndex={(index) => setLightbox((current) => (current ? { ...current, index } : current))}
            onClose={() => setLightbox(null)}
          />
        )}

        {/* Оверлей закрывает меню сообщений по клику мимо */}
        {menuFor && (
          <button
            aria-hidden
            tabIndex={-1}
            className="fixed inset-0 z-10 cursor-default"
            onClick={() => {
              if (longPressFiredRef.current) return; // хвост долгого нажатия
              showMenu(null);
            }}
          />
        )}

        {/* Input area — отступ снизу под «домашнюю полоску» iPhone (composer-bar в globals.css) */}
        <div className="composer-bar px-4 pt-3 md:px-6">
          <form onSubmit={handleSend} className="mx-auto max-w-[45rem]">
            {/* Памятка: написал незнакомый человек. Уходит, как только вы
                ответите (сервер снимет флаг) или нажмёте «Понятно». */}
            {currentChat && showStrangerNotice && (
              <div role="note" className="mb-2 rounded-[16px] bg-card px-3.5 py-3 ring-1 ring-line">
                <div className="flex gap-2.5">
                  <ShieldIcon size={20} className="mt-0.5 shrink-0 text-blue-deep" />
                  <div className="min-w-0 flex-1 text-[0.8125rem] leading-snug">
                    <p className="font-medium text-ink">
                      {displayName(currentChat.name, currentChat.fullName)} пишет вам впервые
                    </p>
                    <p className="mt-0.5 text-ink-muted">
                      Вы раньше не переписывались, общих групп нет.
                      {memberSinceLabel(currentChat.memberSince)
                        ? ` ${memberSinceLabel(currentChat.memberSince)}.`
                        : ""}
                    </p>
                    <p className="mt-1 text-ink-muted">
                      Не переходите по незнакомым ссылкам и никому не сообщайте коды из СМС,
                      пароли и данные карт.
                    </p>
                  </div>
                </div>
                <div className="mt-2.5 flex flex-wrap justify-end gap-1.5">
                  {!currentChat.muted && (
                    <button
                      type="button"
                      onClick={() => void toggleMute()}
                      className="press rounded-full px-3 py-1.5 text-[0.8rem] font-medium text-ink-muted hover:bg-ink/6 hover:text-ink"
                    >
                      Без уведомлений
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openProfile(currentChat.name)}
                    className="press rounded-full px-3 py-1.5 text-[0.8rem] font-medium text-ink-muted hover:bg-ink/6 hover:text-ink"
                  >
                    Профиль
                  </button>
                  <button
                    type="button"
                    onClick={() => dismissStranger(currentChat.id)}
                    className="press rounded-full bg-ink/6 px-3 py-1.5 text-[0.8rem] font-medium text-ink hover:bg-ink/10"
                  >
                    Понятно
                  </button>
                </div>
              </div>
            )}
            {/* Свои отложенные сообщения этого чата */}
            {currentChat && scheduledMessages.length > 0 && !editing && (
              <div className="mb-2 rounded-[12px] bg-ink/5">
                <button
                  type="button"
                  aria-expanded={scheduledOpen}
                  onClick={() => setScheduledOpen((v) => !v)}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-[0.8rem]"
                >
                  <ClockIcon size={16} className="shrink-0 text-blue-deep" />
                  <span className="min-w-0 flex-1 truncate">
                    {scheduledMessages.length === 1
                      ? `Отложенное сообщение — ${formatSendAt(scheduledMessages[0].sendAt)}`
                      : `Отложенных сообщений: ${scheduledMessages.length}, ближайшее ${formatSendAt(scheduledMessages[0].sendAt)}`}
                  </span>
                  <span className="shrink-0 text-ink-muted">{scheduledOpen ? "Скрыть" : "Показать"}</span>
                </button>
                {scheduledOpen && (
                  <ul className="max-h-48 space-y-1 overflow-y-auto border-t border-ink/8 px-2 py-2">
                    {scheduledMessages.map((item) => (
                      <li key={item.id} className="flex items-center gap-2 rounded-[10px] px-1 py-1">
                        <div className="min-w-0 flex-1">
                          <p className="text-[0.7rem] text-ink-muted">{formatSendAt(item.sendAt)}</p>
                          <p className="flex items-center gap-1 text-[0.8125rem]">
                            {item.attachment && <AttachmentKindIcon kind={item.attachment} size={14} />}
                            <span className="truncate">{item.text}</span>
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => void scheduledAction(item, "sendNow")}
                          className="press shrink-0 rounded-full bg-btn px-2.5 py-1 text-[0.75rem] font-medium text-white"
                        >
                          Отправить сейчас
                        </button>
                        <button
                          type="button"
                          aria-label="Отменить отложенное"
                          title="Отменить"
                          onClick={() => void scheduledAction(item, "cancel")}
                          className="press flex size-7 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-danger/10 hover:text-danger"
                        >
                          <TrashIcon size={16} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {editing && (
              <div className="mb-2 rounded-[12px] bg-ink/5 px-3 py-2">
                <p className="mb-1 flex items-center gap-1.5 text-[0.75rem] font-medium text-blue-deep">
                  <EditIcon size={15} />
                  Редактирование
                </p>
                <textarea
                  autoFocus
                  rows={2}
                  value={editing.text}
                  onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                  onKeyDown={(e) => {
                    if (enterSends(e)) {
                      e.preventDefault();
                      void saveEdit();
                    }
                  }}
                  maxLength={MAX_MESSAGE_LENGTH}
                  className="w-full resize-none bg-transparent text-base leading-[1.4] outline-none"
                />
                <div className="mt-1 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditing(null)}
                    className="rounded-[8px] px-2 py-1 text-[0.8rem] text-ink-muted hover:text-ink"
                  >
                    Отмена
                  </button>
                  <button
                    type="button"
                    onClick={saveEdit}
                    disabled={!editing.text.trim()}
                    className="rounded-[8px] bg-btn px-3 py-1 text-[0.8rem] font-medium text-white disabled:opacity-40"
                  >
                    Сохранить
                  </button>
                </div>
              </div>
            )}

            {attachments.length === 1 && (
              <div className="mb-2 flex items-center gap-2 rounded-[12px] bg-ink/5 px-3 py-2">
                <AttachmentThumb item={attachments[0]} className="size-10 rounded-[8px]" />
                <span className="min-w-0 flex-1 truncate text-[0.8rem]">{attachments[0].name}</span>
                <button
                  type="button"
                  aria-label="Убрать вложение"
                  onClick={() => setAttachments([])}
                  className="flex size-6 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-ink/8 hover:text-ink"
                >
                  <CloseIcon size={16} strokeWidth={2} />
                </button>
              </div>
            )}
            {attachments.length > 1 && (
              <div className="mb-2 rounded-[12px] bg-ink/5 px-3 py-2">
                <div className="mb-1.5 flex items-center text-[0.8rem] text-ink-muted">
                  <span className="flex-1">
                    Альбом · {attachments.length} из {MAX_ALBUM}
                  </span>
                  <button
                    type="button"
                    onClick={() => setAttachments([])}
                    className="rounded-full px-2 py-0.5 hover:bg-ink/8 hover:text-ink"
                  >
                    Убрать все
                  </button>
                </div>
                <div className="flex gap-1.5 overflow-x-auto pb-0.5">
                  {attachments.map((item, index) => (
                    <div key={`${index}-${item.name}`} className="relative shrink-0">
                      <AttachmentThumb item={item} className="size-14 rounded-[10px]" />
                      <button
                        type="button"
                        aria-label={`Убрать ${item.name}`}
                        onClick={() => setAttachments((list) => list.filter((_, i) => i !== index))}
                        className="absolute right-0.5 top-0.5 flex size-5 items-center justify-center rounded-full bg-ink/60 text-white hover:bg-ink/80"
                      >
                        <CloseIcon size={12} strokeWidth={2.4} />
                      </button>
                    </div>
                  ))}
                  {attachments.length < MAX_ALBUM && (
                    <button
                      type="button"
                      aria-label="Добавить ещё"
                      onClick={() => fileInputRef.current?.click()}
                      className="flex size-14 shrink-0 items-center justify-center rounded-[10px] border border-dashed border-line text-[1.4rem] text-ink-muted hover:bg-ink/5 hover:text-ink"
                    >
                      +
                    </button>
                  )}
                </div>
              </div>
            )}

            {replyTo && (
              <div className="mb-2 flex items-center gap-2 rounded-[12px] bg-ink/5 px-3 py-2">
                <ReplyIcon size={18} className="shrink-0 text-blue" />
                <div className="min-w-0 flex-1 text-[0.8rem]">
                  <span className="block font-medium">Ответ {displayName(replyTo.sender)}</span>
                  <span className="block truncate text-ink-muted">
                    {replyTo.text || attachmentLabel(replyTo.attachment?.kind)}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label="Отменить ответ"
                  onClick={() => setReplyTo(null)}
                  className="flex size-6 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-ink/8 hover:text-ink"
                >
                  <CloseIcon size={16} strokeWidth={2} />
                </button>
              </div>
            )}
            <div className="relative flex items-end gap-1">
              {!recording && (
                <button
                  type="button"
                  aria-label="Прикрепить фото или видео"
                  onClick={() => fileInputRef.current?.click()}
                  className="press flex size-10 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-ink/8 hover:text-ink"
                >
                  <PaperclipIcon size={22} />
                </button>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,video/*"
                multiple
                hidden
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  if (files.length > 0) void pickAttachments(files);
                  e.target.value = "";
                }}
              />
              {recording ? (
                <div className="flex h-[46px] flex-1 items-center gap-3 rounded-[24px] bg-field px-4">
                  {/* Панель записи вместо поля: красный пульс, таймер, отмена и отправка */}
                  <span className="relative flex size-3">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-danger opacity-60" />
                    <span className="relative inline-flex size-3 rounded-full bg-danger" />
                  </span>
                  <span className="text-[0.9rem] tabular-nums text-ink">
                    {formatRecordTime(recordSeconds)}
                  </span>
                  <span className="hidden text-[0.8rem] text-ink-muted sm:block">
                    запись голосового…
                  </span>
                  <span className="flex-1" />
                  <button
                    type="button"
                    aria-label="Отменить запись"
                    onClick={() => stopRecording(false)}
                    className="press flex size-9 items-center justify-center rounded-full text-ink-muted hover:bg-ink/8 hover:text-ink"
                  >
                    <TrashIcon size={20} />
                  </button>
                  <button
                    type="button"
                    aria-label="Отправить голосовое"
                    onClick={() => stopRecording(true)}
                    className="press flex size-10 items-center justify-center rounded-full bg-btn text-white"
                  >
                    <SendIcon size={20} strokeWidth={2.2} />
                  </button>
                </div>
              ) : (
              <>
              <textarea
                ref={textareaRef}
                rows={1}
                value={message}
                onChange={(e) => {
                  setMessage(e.target.value);
                  if (selectedChat) draftsRef.current.set(selectedChat, e.target.value);
                  autoResize();
                  notifyTyping();
                }}
                onKeyDown={(e) => {
                  // Enter отправляет, Shift+Enter переносит строку (см. enterSends)
                  if (enterSends(e)) {
                    e.preventDefault();
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder={currentChat ? "Сообщение..." : "Выберите чат"}
                disabled={!currentChat}
                maxLength={MAX_MESSAGE_LENGTH}
                className={`composer-textarea max-h-32 w-full resize-none rounded-[24px] border-none bg-field py-3 pl-5 text-base leading-[1.4] outline-none transition-colors focus:bg-card focus:ring-1 focus:ring-line disabled:opacity-60 ${
                  message.trim() || attachments.length > 0 ? "pr-24" : "pr-14"
                }`}
              />
              {(message.trim() || attachments.length > 0) && (
                <button
                  type="button"
                  aria-label="Отправить позже"
                  title="Отправить позже"
                  disabled={!currentChat}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setSchedulePickerOpen(true)}
                  className="press absolute bottom-[5px] right-[48px] flex size-9 items-center justify-center rounded-full text-ink-muted hover:bg-ink/8 hover:text-ink disabled:opacity-40"
                >
                  <ClockIcon size={20} />
                </button>
              )}
              {message.trim() || attachments.length > 0 ? (
                <button
                  type="submit"
                  aria-label="Отправить"
                  disabled={!currentChat}
                  // Нажатие не забирает фокус у поля — клавиатура не закрывается
                  // после каждого сообщения и экран не прыгает.
                  onMouseDown={(e) => e.preventDefault()}
                  className="press absolute bottom-[3px] right-[3px] flex size-10 items-center justify-center rounded-full bg-btn text-white disabled:opacity-40"
                >
                  <SendIcon size={20} strokeWidth={2.2} />
                </button>
              ) : (
                <button
                  type="button"
                  aria-label="Записать голосовое"
                  disabled={!currentChat}
                  onClick={() => void startRecording()}
                  className="press absolute bottom-[3px] right-[3px] flex size-10 items-center justify-center rounded-full text-ink-muted hover:bg-ink/10 hover:text-ink disabled:opacity-40"
                >
                  <MicIcon size={22} />
                </button>
              )}
              </>
              )}
            </div>
            <div className="flex h-5 items-start justify-between gap-2 pt-1">
              {mediaError ? (
                <span className="flex items-center gap-1 text-[0.75rem] text-danger">
                  <AlertIcon size={14} className="shrink-0" />
                  {mediaError}
                </span>
              ) : sendingCount > 0 ? (
                <span className="text-[0.75rem] text-ink-muted">Отправка…</span>
              ) : flash ? (
                <span role="status" className="flex items-center gap-1 text-[0.75rem] text-ink-muted">
                  <BookmarkIcon size={14} className="shrink-0" />
                  {flash}
                </span>
              ) : null}
              <span className="flex-1" />
              {message.length > COUNTER_THRESHOLD && (
                <span
                  className={`text-[0.75rem] ${
                    message.length >= MAX_MESSAGE_LENGTH ? "text-danger" : "text-ink-muted"
                  }`}
                >
                  {message.length} / {MAX_MESSAGE_LENGTH}
                </span>
              )}
            </div>
          </form>
        </div>
      </main>
    </div>
  );
}
