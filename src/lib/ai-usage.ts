import { stmt } from "./db";
import type { LlmUsage } from "./assistant-llm";

/*
  Учёт затрат на нейросеть: по строке в `ai_usage` на каждый ответ Kilin.
  Нужен, чтобы знать, сколько стоит человек, и считать бюджет тарифов
  (src/lib/plans.ts). Деньги — в миллионных долях доллара (целые числа),
  в рубли переводит `costRub` по курсу из KILIN_FX_RUB.

  Токены берутся из ответа API, если он их сообщил (Anthropic — всегда,
  OpenAI-совместимые прокси — не все). Иначе — оценка по длине текста
  (`estimated = 1`): без токенов рассуждений модели, поэтому реальный
  расход может быть немного выше.
*/

// Доллары за 1 млн токенов (вход, выход) по официальному прайсу. Строка
// модели приводится к нижнему регистру, точки — к дефису; берётся первое
// совпадение, поэтому частные случаи стоят выше общих.
const PRICES: { match: RegExp; input: number; output: number }[] = [
  { match: /fable|mythos/, input: 10, output: 50 },
  { match: /opus-5-5/, input: 4, output: 20 },
  { match: /opus/, input: 5, output: 25 },
  { match: /sonnet-4/, input: 3, output: 15 },
  { match: /sonnet/, input: 2, output: 10 },
  { match: /haiku/, input: 1, output: 5 },
];
// Незнакомая модель — по цене Opus: лучше переоценить расход, чем недооценить.
const DEFAULT_PRICE = { input: 5, output: 25 };
const CACHE_READ = 0.1;
const CACHE_WRITE = 1.25;

// Приблизительно: русский текст — около 2,5 символа на токен; фото — 1500 токенов.
const CHARS_PER_TOKEN = 2.5;
export const IMAGE_TOKENS = 1500;

export function estimateTokens(chars: number): number {
  return Math.ceil(Math.max(0, chars) / CHARS_PER_TOKEN);
}

function positiveNumber(raw: string | undefined): number | null {
  const value = Number(raw);
  return raw && Number.isFinite(value) && value > 0 ? value : null;
}

// KILIN_AI_PRICE_IN / KILIN_AI_PRICE_OUT — цена вашего прокси, если она
// отличается от официальной ($ за 1 млн токенов).
export function priceFor(model: string): { input: number; output: number } {
  const input = positiveNumber(process.env.KILIN_AI_PRICE_IN);
  const output = positiveNumber(process.env.KILIN_AI_PRICE_OUT);
  if (input !== null && output !== null) return { input, output };
  const id = model.toLowerCase().replace(/\./g, "-");
  return PRICES.find((price) => price.match.test(id)) ?? DEFAULT_PRICE;
}

// $ за 1 млн токенов = микродоллары за токен.
export function costMicroUsd(model: string, usage: LlmUsage): number {
  const price = priceFor(model);
  return Math.round(
    usage.inputTokens * price.input +
      usage.outputTokens * price.output +
      usage.cacheReadTokens * price.input * CACHE_READ +
      usage.cacheWriteTokens * price.input * CACHE_WRITE,
  );
}

// Курс для оценки в рублях (KILIN_FX_RUB); по умолчанию — ориентир сентября 2026.
export function fxRub(): number {
  return positiveNumber(process.env.KILIN_FX_RUB) ?? 84;
}

export function costRub(microUsd: number): number {
  return (microUsd / 1_000_000) * fxRub();
}

/* ----- Подсчёт за один ответ ----- */

// Ответ Kilin — это один или несколько запросов к API (после каждого
// поиска модель вызывается снова с растущим контекстом).
export type UsageTally = {
  rounds: number;
  toolCalls: number;
  usage: LlmUsage;
  estimated: boolean;
};

export function newTally(): UsageTally {
  return {
    rounds: 0,
    toolCalls: 0,
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    estimated: false,
  };
}

export function addRound(tally: UsageTally, reported: LlmUsage | null, inputChars: number, outputChars: number, images = 0): void {
  tally.rounds += 1;
  const usage: LlmUsage = reported ?? {
    inputTokens: estimateTokens(inputChars) + images * IMAGE_TOKENS,
    outputTokens: estimateTokens(outputChars),
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
  if (!reported) tally.estimated = true;
  tally.usage.inputTokens += usage.inputTokens;
  tally.usage.outputTokens += usage.outputTokens;
  tally.usage.cacheReadTokens += usage.cacheReadTokens;
  tally.usage.cacheWriteTokens += usage.cacheWriteTokens;
}

export function recordAiUsage(userId: string, model: string, tally: UsageTally): void {
  if (tally.rounds === 0) return;
  // Одна вставка — без write(): учёт не данные для клиентов, будить из-за него
  // потоки /api/events всех людей незачем (так же устроен markSeen в db.ts).
  stmt(
    `INSERT INTO ai_usage (user_id, created_at, model, rounds, tool_calls, input_tokens, output_tokens,
       cache_read_tokens, cache_write_tokens, estimated, cost_micro_usd)
     VALUES (@user, @at, @model, @rounds, @tools, @input, @output, @read, @write, @estimated, @cost)`,
  ).run({
    user: userId,
    at: Date.now(),
    model: model.slice(0, 200),
    rounds: tally.rounds,
    tools: tally.toolCalls,
    input: tally.usage.inputTokens,
    output: tally.usage.outputTokens,
    read: tally.usage.cacheReadTokens,
    write: tally.usage.cacheWriteTokens,
    estimated: tally.estimated ? 1 : 0,
    cost: costMicroUsd(model, tally.usage),
  });
}

/* ----- Сводка для человека ----- */

// «Сегодня» и «в этом месяце» — по московскому времени (UTC+3, без перехода).
const MSK_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function dayStartMsk(now: number): number {
  return Math.floor((now + MSK_MS) / DAY_MS) * DAY_MS - MSK_MS;
}

export function monthStartMsk(now: number): number {
  const shifted = new Date(now + MSK_MS);
  return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1) - MSK_MS;
}

export type AiUsageSummary = { answersToday: number; answersMonth: number };

export function usageSummary(userId: string, now = Date.now()): AiUsageSummary {
  const count = (since: number) =>
    (stmt("SELECT COUNT(*) AS n FROM ai_usage WHERE user_id = ? AND created_at >= ?").get(userId, since) as { n: number }).n;
  return { answersToday: count(dayStartMsk(now)), answersMonth: count(monthStartMsk(now)) };
}
