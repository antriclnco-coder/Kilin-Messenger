import { stmt, write } from "./db";
import { usageSummary, type AiUsageSummary } from "./ai-usage";

/*
  Тарифы Kilin. Каталог отдаёт сервер (GET /api/plan), а не приложение:
  цену и тексты можно поправить без новой сборки. Покупка пока закрыта —
  у всех «free»; когда появится оплата (StoreKit + уведомления App Store),
  она выставит users.plan / plan_until, а `purchase.available` станет true.
  Ограничений по тарифу сейчас нет: действуют прежние лимиты Kilin
  (KILIN_AI_HOURLY_LIMIT / KILIN_AI_DAILY_LIMIT). Контракт — docs/api.md.
*/

export type PlanId = "free" | "plus";

export type PlanFeature = {
  id: string;
  // Имя значка SF Symbols.
  icon: string;
  title: string;
  text: string;
};

export type PlanInfo = {
  id: PlanId;
  name: string;
  tagline: string;
  // null — бесплатный.
  price: { amount: number; currency: "RUB"; period: "month" } | null;
  features: PlanFeature[];
};

// Строка сравнения тарифов: значение — "yes", "no" или короткий текст.
export type PlanCompareRow = { title: string; free: string; plus: string };

const FREE: PlanInfo = {
  id: "free",
  name: "Бесплатный",
  tagline: "Всё для общения и ИИ-ассистент для повседневных вопросов",
  price: null,
  features: [
    { id: "chats", icon: "bubble.left.and.bubble.right", title: "Чаты, группы и звонки", text: "Сообщения, фото, видео, голосовые и кружки, звонки один на один." },
    { id: "assistant", icon: "sparkles", title: "Kilin — ИИ-ассистент", text: "Отвечает на вопросы, понимает фото и голосовые, ищет в интернете." },
    { id: "privacy", icon: "lock", title: "Приватность", text: "Скрытое время захода, контроль звонков и приглашений, самоудаление аккаунта." },
  ],
};

const PLUS: PlanInfo = {
  id: "plus",
  name: "Kilin Plus",
  tagline: "Умнее, глубже и приватнее",
  price: { amount: 349, currency: "RUB", period: "month" },
  features: [
    { id: "smart", icon: "brain.head.profile", title: "Умный режим", text: "Более точные и развёрнутые ответы, лучше справляется со сложными задачами и фото." },
    { id: "research", icon: "text.magnifyingglass", title: "Режим «Исследование»", text: "Kilin изучает вопрос по нескольким сайтам и собирает ответ со ссылками на источники." },
    { id: "volume", icon: "infinity", title: "Больше ответов", text: "Увеличенный ежемесячный объём для Kilin — хватит на общение каждый день." },
    { id: "relay", icon: "eye.slash", title: "Звонки со скрытым IP", text: "Звонок идёт через сервер Kilin: собеседник не узнает ваш IP-адрес." },
    { id: "themes", icon: "paintpalette", title: "Темы и иконки Plus", text: "Эксклюзивные темы чатов, обои и значки приложения." },
  ],
};

const COMPARE: PlanCompareRow[] = [
  { title: "Чаты, группы и звонки", free: "yes", plus: "yes" },
  { title: "ИИ-ассистент Kilin", free: "Базовый", plus: "Расширенный" },
  { title: "Умный режим", free: "no", plus: "yes" },
  { title: "Режим «Исследование»", free: "no", plus: "yes" },
  { title: "Звонки со скрытым IP", free: "no", plus: "yes" },
  { title: "Темы и иконки Plus", free: "no", plus: "yes" },
];

export const PLAN_CATALOG: PlanInfo[] = [FREE, PLUS];

// Покупка закрыта: включается вместе с оплатой в приложении.
const PURCHASE = {
  available: false,
  note: "Покупка пока недоступна. Мы сообщим, когда откроется.",
};

const FOOTNOTE = "Состав и стоимость тарифов могут измениться до открытия покупки. Основные функции мессенджера останутся бесплатными.";

// KILIN_PLANS_HIDDEN=1 — прятать экран тарифов в приложении (например,
// на время проверки App Store: покупки ещё нет).
export function plansVisible(): boolean {
  return process.env.KILIN_PLANS_HIDDEN !== "1";
}

function isPlanId(value: unknown): value is PlanId {
  return value === "free" || value === "plus";
}

export type CurrentPlan = { id: PlanId; until: number | null };

// Действующий тариф: истёкший plan_until — снова free.
export function currentPlan(userId: string, now = Date.now()): CurrentPlan {
  const row = stmt("SELECT plan, plan_until FROM users WHERE id = ?").get(userId) as
    | { plan: string; plan_until: number | null }
    | undefined;
  if (!row || !isPlanId(row.plan) || row.plan === "free") return { id: "free", until: null };
  if (row.plan_until !== null && row.plan_until < now) return { id: "free", until: null };
  return { id: row.plan, until: row.plan_until };
}

export function planNotifyOf(userId: string): boolean {
  const row = stmt("SELECT plan_notify FROM users WHERE id = ?").get(userId) as { plan_notify: number | null } | undefined;
  return row?.plan_notify != null;
}

// «Сообщите, когда откроется»: метка времени — заодно счётчик интереса к тарифу.
export function setPlanNotify(userId: string, enabled: boolean): void {
  write(() => {
    if (enabled) {
      stmt("UPDATE users SET plan_notify = COALESCE(plan_notify, ?) WHERE id = ?").run(Date.now(), userId);
    } else {
      stmt("UPDATE users SET plan_notify = NULL WHERE id = ?").run(userId);
    }
  });
}

export type PlanOverview = {
  visible: boolean;
  current: CurrentPlan;
  plans: PlanInfo[];
  compare: PlanCompareRow[];
  purchase: { available: boolean; note: string };
  footnote: string;
  notify: boolean;
  usage: AiUsageSummary;
};

export function planOverview(userId: string): PlanOverview {
  return {
    visible: plansVisible(),
    current: currentPlan(userId),
    plans: PLAN_CATALOG,
    compare: COMPARE,
    purchase: PURCHASE,
    footnote: FOOTNOTE,
    notify: planNotifyOf(userId),
    usage: usageSummary(userId),
  };
}
