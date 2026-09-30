import { stmt, write } from "./db";
import { DEFAULT_LANG, fill, UNKNOWN_DEVICE, type Lang, type Localized } from "./i18n";
import { pushToUser } from "./push";
import { addMember, insertChat, insertMessage } from "./rows";
import type { SessionInfo } from "./auth";

/*
  «Системные уведомления» — служебный чат каждого пользователя, как
  «Telegram» с галочкой: входы в аккаунт с новых устройств, завершённые
  сеансы и другие события безопасности. Писать туда нельзя, только читать.

  Чат только для одного человека (`sys:<userId>`), сообщения в нём — от
  служебного отправителя SYSTEM_SENDER_ID (записи пользователя у него нет).
  Старые сборки приложения этот вид чата не знают, поэтому в список он
  попадает, только если клиент попросил (`GET /api/chats?system=1`).
*/

export const SYSTEM_TITLE = "Системные уведомления";
export const SYSTEM_SENDER_ID = "system";
export const SYSTEM_SENDER_NAME = "system";
export const SYSTEM_EMOJI = "🔔";
export const SYSTEM_GRADIENT = 0;

// Тексты уведомлений на языках интерфейса ({0}, {1} — подстановки). Пишутся в базу на языке,
// с которого сделано действие: потом текст уже не меняется.
const TEXTS = {
  title: {
    ru: SYSTEM_TITLE,
    uk: "Системні сповіщення",
    en: "System notifications",
    de: "Systemmitteilungen",
    es: "Notificaciones del sistema",
    fr: "Notifications système",
    pt: "Notificações do sistema",
    it: "Notifiche di sistema",
    tr: "Sistem bildirimleri",
    pl: "Powiadomienia systemowe",
  },
  welcome: {
    ru:
      "Здесь Kilin сообщает о важном для вашего аккаунта: входах с новых устройств, " +
      "завершённых сеансах и других событиях безопасности.\n\n" +
      "Если увидите вход, который делали не вы, откройте Профиль → Устройства и завершите этот сеанс.",
    uk:
      "Тут Kilin повідомляє про важливе для вашого акаунта: входи з нових пристроїв, " +
      "завершені сеанси та інші події безпеки.\n\n" +
      "Якщо побачите вхід, який робили не ви, відкрийте Профіль → Пристрої та завершіть цей сеанс.",
    en:
      "Here Kilin tells you about things that matter for your account: sign-ins from new devices, " +
      "ended sessions and other security events.\n\n" +
      "If you see a sign-in that wasn’t you, open Profile → Devices and end that session.",
    de:
      "Hier informiert dich Kilin über Wichtiges für dein Konto: Anmeldungen von neuen Geräten, " +
      "beendete Sitzungen und andere Sicherheitsereignisse.\n\n" +
      "Siehst du eine Anmeldung, die nicht von dir war, öffne Profil → Geräte und beende diese Sitzung.",
    es:
      "Aquí Kilin te avisa de lo importante para tu cuenta: inicios de sesión desde dispositivos nuevos, " +
      "sesiones cerradas y otros eventos de seguridad.\n\n" +
      "Si ves un inicio de sesión que no hiciste tú, abre Perfil → Dispositivos y cierra esa sesión.",
    fr:
      "Ici, Kilin t’informe de ce qui compte pour ton compte : connexions depuis de nouveaux appareils, " +
      "sessions terminées et autres événements de sécurité.\n\n" +
      "Si tu vois une connexion qui n’est pas la tienne, ouvre Profil → Appareils et termine cette session.",
    pt:
      "Aqui o Kilin avisa sobre o que é importante para a sua conta: acessos de novos dispositivos, " +
      "sessões encerradas e outros eventos de segurança.\n\n" +
      "Se você vir um acesso que não foi seu, abra Perfil → Dispositivos e encerre essa sessão.",
    it:
      "Qui Kilin ti avvisa di ciò che conta per il tuo account: accessi da nuovi dispositivi, " +
      "sessioni terminate e altri eventi di sicurezza.\n\n" +
      "Se vedi un accesso che non hai fatto tu, apri Profilo → Dispositivi e termina quella sessione.",
    tr:
      "Kilin burada hesabınla ilgili önemli şeyleri bildirir: yeni cihazlardan girişler, " +
      "sonlandırılan oturumlar ve diğer güvenlik olayları.\n\n" +
      "Senin yapmadığın bir giriş görürsen Profil → Cihazlar bölümünü açıp o oturumu sonlandır.",
    pl:
      "Tutaj Kilin informuje o ważnych sprawach twojego konta: logowaniach z nowych urządzeń, " +
      "zakończonych sesjach i innych zdarzeniach bezpieczeństwa.\n\n" +
      "Jeśli zobaczysz logowanie, którego nie wykonałeś(-aś), otwórz Profil → Urządzenia i zakończ tę sesję.",
  },
  signInTitle: {
    ru: "Новый вход в аккаунт",
    uk: "Новий вхід в акаунт",
    en: "New sign-in to your account",
    de: "Neue Anmeldung bei deinem Konto",
    es: "Nuevo inicio de sesión en tu cuenta",
    fr: "Nouvelle connexion à ton compte",
    pt: "Novo acesso à sua conta",
    it: "Nuovo accesso al tuo account",
    tr: "Hesabına yeni giriş",
    pl: "Nowe logowanie na konto",
  },
  device: {
    ru: "Устройство: {0}", uk: "Пристрій: {0}", en: "Device: {0}", de: "Gerät: {0}", es: "Dispositivo: {0}",
    fr: "Appareil : {0}", pt: "Dispositivo: {0}", it: "Dispositivo: {0}", tr: "Cihaz: {0}", pl: "Urządzenie: {0}",
  },
  system: {
    ru: "Система: {0}", uk: "Система: {0}", en: "System: {0}", de: "System: {0}", es: "Sistema: {0}",
    fr: "Système : {0}", pt: "Sistema: {0}", it: "Sistema: {0}", tr: "Sistem: {0}", pl: "System: {0}",
  },
  app: {
    ru: "Приложение: {0}", uk: "Застосунок: {0}", en: "App: {0}", de: "App: {0}", es: "App: {0}",
    fr: "App : {0}", pt: "App: {0}", it: "App: {0}", tr: "Uygulama: {0}", pl: "Aplikacja: {0}",
  },
  ip: {
    ru: "IP-адрес: {0}", uk: "IP-адреса: {0}", en: "IP address: {0}", de: "IP-Adresse: {0}", es: "Dirección IP: {0}",
    fr: "Adresse IP : {0}", pt: "Endereço IP: {0}", it: "Indirizzo IP: {0}", tr: "IP adresi: {0}", pl: "Adres IP: {0}",
  },
  notYou: {
    ru: "Если это были не вы, откройте Профиль → Устройства и завершите этот сеанс.",
    uk: "Якщо це були не ви, відкрийте Профіль → Пристрої та завершіть цей сеанс.",
    en: "If this wasn’t you, open Profile → Devices and end this session.",
    de: "Warst du das nicht, öffne Profil → Geräte und beende diese Sitzung.",
    es: "Si no fuiste tú, abre Perfil → Dispositivos y cierra esa sesión.",
    fr: "Si ce n’était pas toi, ouvre Profil → Appareils et termine cette session.",
    pt: "Se não foi você, abra Perfil → Dispositivos e encerre essa sessão.",
    it: "Se non sei stato tu, apri Profilo → Dispositivi e termina quella sessione.",
    tr: "Bu sen değilsen Profil → Cihazlar bölümünü açıp bu oturumu sonlandır.",
    pl: "Jeśli to nie ty, otwórz Profil → Urządzenia i zakończ tę sesję.",
  },
  signInPush: {
    ru: "Новый вход: {0}", uk: "Новий вхід: {0}", en: "New sign-in: {0}", de: "Neue Anmeldung: {0}",
    es: "Nuevo inicio de sesión: {0}", fr: "Nouvelle connexion : {0}", pt: "Novo acesso: {0}",
    it: "Nuovo accesso: {0}", tr: "Yeni giriş: {0}", pl: "Nowe logowanie: {0}",
  },
  sessionEnded: {
    ru: "Сеанс завершён", uk: "Сеанс завершено", en: "Session ended", de: "Sitzung beendet",
    es: "Sesión cerrada", fr: "Session terminée", pt: "Sessão encerrada", it: "Sessione terminata",
    tr: "Oturum sonlandırıldı", pl: "Sesja zakończona",
  },
  sessionsEnded: {
    ru: "Завершено сеансов: {0}", uk: "Завершено сеансів: {0}", en: "Sessions ended: {0}",
    de: "Beendete Sitzungen: {0}", es: "Sesiones cerradas: {0}", fr: "Sessions terminées : {0}",
    pt: "Sessões encerradas: {0}", it: "Sessioni terminate: {0}", tr: "Sonlandırılan oturum: {0}",
    pl: "Zakończone sesje: {0}",
  },
  andMore: {
    ru: "• и ещё {0}", uk: "• і ще {0}", en: "• and {0} more", de: "• und {0} weitere", es: "• y {0} más",
    fr: "• et {0} de plus", pt: "• e mais {0}", it: "• e altri {0}", tr: "• ve {0} tane daha", pl: "• i jeszcze {0}",
  },
  fromDevice: {
    ru: "С устройства: {0}", uk: "З пристрою: {0}", en: "From device: {0}", de: "Vom Gerät: {0}",
    es: "Desde el dispositivo: {0}", fr: "Depuis l’appareil : {0}", pt: "Do dispositivo: {0}",
    it: "Dal dispositivo: {0}", tr: "Cihaz: {0}", pl: "Z urządzenia: {0}",
  },
} satisfies Record<string, Localized>;

export function systemChatId(userId: string): string {
  return `sys:${userId}`;
}

export function isSystemChatId(chatId: string): boolean {
  return chatId.startsWith("sys:");
}

// Название чата на языке пользователя — для push.
export function systemTitle(lang: Lang): string {
  return TEXTS.title[lang];
}

function addNotice(userId: string, text: string): string {
  return insertMessage({ chatId: systemChatId(userId), senderId: SYSTEM_SENDER_ID, text }).id;
}

// Внутри write(): заводит чат, если его ещё нет, — с приветствием.
export function ensureSystemChat(userId: string, lang: Lang = DEFAULT_LANG): void {
  const id = systemChatId(userId);
  if (stmt("SELECT 1 FROM chats WHERE id = ?").get(id)) return;
  if (!stmt("SELECT 1 FROM users WHERE id = ?").get(userId)) return;
  insertChat({
    id,
    kind: "system",
    title: null,
    avatar: null,
    emoji: null,
    color: null,
    gradient: null,
    createdBy: null,
    createdAt: Date.now(),
  });
  addMember(id, userId);
  addNotice(userId, TEXTS.welcome[lang]);
}

function postNotice(userId: string, text: string, lang: Lang): string | null {
  return write(() => {
    if (!stmt("SELECT 1 FROM users WHERE id = ?").get(userId)) return null;
    ensureSystemChat(userId, lang);
    return addNotice(userId, text);
  });
}

// Уведомление в чат и push на устройства пользователя. Ошибки не мешают
// основному действию (вход, завершение сеанса) — они уже сделаны.
export async function sendSystemNotice(userId: string, text: string, pushBody: string, lang: Lang): Promise<void> {
  try {
    const messageId = postNotice(userId, text, lang);
    if (!messageId) return;
    await pushToUser(userId, {
      title: TEXTS.title[lang],
      body: pushBody,
      chatId: systemChatId(userId),
      tag: `kilin-${systemChatId(userId)}`,
      messageId,
      category: "NOTICE",
    });
  } catch (error) {
    console.error("system notice failed", error);
  }
}

function describeDevice(info: SessionInfo, lang: Lang): string {
  return info.device ?? UNKNOWN_DEVICE[lang];
}

// Вход в аккаунт: где и с чего вошли.
export function noticeSignIn(userId: string, info: SessionInfo, lang: Lang): Promise<void> {
  const device = describeDevice(info, lang);
  const lines = [TEXTS.signInTitle[lang], ""];
  lines.push(fill(TEXTS.device[lang], device));
  if (info.system) lines.push(fill(TEXTS.system[lang], info.system));
  if (info.app) lines.push(fill(TEXTS.app[lang], info.app));
  if (info.ip) lines.push(fill(TEXTS.ip[lang], info.ip));
  lines.push("", TEXTS.notYou[lang]);
  return sendSystemNotice(userId, lines.join("\n"), fill(TEXTS.signInPush[lang], device), lang);
}

// Сеансы завершили с другого устройства.
export function noticeSessionsTerminated(
  userId: string,
  devices: string[],
  by: SessionInfo,
  lang: Lang,
): Promise<void> {
  if (devices.length === 0) return Promise.resolve();
  const title =
    devices.length === 1 ? TEXTS.sessionEnded[lang] : fill(TEXTS.sessionsEnded[lang], devices.length);
  const lines = [title, ""];
  for (const device of devices.slice(0, 10)) lines.push(`• ${device}`);
  if (devices.length > 10) lines.push(fill(TEXTS.andMore[lang], devices.length - 10));
  lines.push("", fill(TEXTS.fromDevice[lang], describeDevice(by, lang)));
  return sendSystemNotice(userId, lines.join("\n"), title, lang);
}
