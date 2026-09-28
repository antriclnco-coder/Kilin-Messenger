/*
  Запрос к нейросети Kilin с потоковым ответом.

  Сервер ходит к API сам: ключ живёт только в .env сервера и в приложение
  не попадает (из сборки iOS его можно было бы достать). Настройки:

    KILIN_AI_API_KEY     ключ (обязательно)
    KILIN_AI_BASE_URL    адрес API, по умолчанию https://185.221.214.224.sslip.io/v1
    KILIN_AI_MODEL       модель, по умолчанию claude-opus-5
    KILIN_AI_PROTOCOL    openai (POST /chat/completions, по умолчанию)
                         или anthropic (POST /messages)
    KILIN_AI_MAX_TOKENS  предел длины ответа, по умолчанию 4096

  Оба формата сводятся к одному потоку событий: кусок текста, признак
  «модель думает», вызов инструментов (поиск, открыть страницу), конец
  (с причиной) — дальше runner не знает, какой протокол был.
*/

export type LlmImage = { mediaType: string; base64: string };
export type LlmPart = { type: "text"; text: string } | { type: "image"; image: LlmImage };
export type LlmMessage = { role: "user" | "assistant"; content: LlmPart[] };

// Инструменты: модель просит вызвать функцию (arguments — JSON-строка),
// сервер выполняет и возвращает результат следующим ходом.
export type LlmTool = { name: string; description: string; parameters: Record<string, unknown> };
export type LlmToolCall = { id: string; name: string; arguments: string };
export type LlmToolResult = { id: string; name: string; content: string };

// Ход диалога: реплика (у ответа модели — возможно, с вызовами) или результаты инструментов.
export type LlmTurn =
  | { role: "user"; content: LlmPart[] }
  | { role: "assistant"; content: LlmPart[]; toolCalls?: LlmToolCall[] }
  | { role: "tool"; results: LlmToolResult[] };

// Сколько токенов API насчитал за один запрос (если сообщил).
export type LlmUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

export type LlmEvent =
  | { type: "text"; text: string }
  | { type: "thinking" }
  | { type: "tool_calls"; calls: LlmToolCall[] }
  | { type: "usage"; usage: LlmUsage }
  | { type: "done"; truncated: boolean };

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

export type LlmConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  protocol: "openai" | "anthropic";
  maxTokens: number;
};

export function llmConfig(): LlmConfig | null {
  const apiKey = process.env.KILIN_AI_API_KEY?.trim();
  if (!apiKey) return null;
  const maxTokens = Number(process.env.KILIN_AI_MAX_TOKENS);
  return {
    apiKey,
    baseUrl: (process.env.KILIN_AI_BASE_URL?.trim() || "https://185.221.214.224.sslip.io/v1").replace(/\/+$/, ""),
    model: process.env.KILIN_AI_MODEL?.trim() || "claude-opus-5",
    protocol: process.env.KILIN_AI_PROTOCOL?.trim().toLowerCase() === "anthropic" ? "anthropic" : "openai",
    maxTokens: Number.isInteger(maxTokens) && maxTokens > 0 ? maxTokens : 4096,
  };
}

// Нет данных от API дольше этого — считаем соединение зависшим.
const IDLE_TIMEOUT_MS = 90_000;

export async function* streamCompletion(
  config: LlmConfig,
  system: string,
  messages: LlmTurn[],
  signal: AbortSignal,
  tools?: LlmTool[],
): AsyncGenerator<LlmEvent> {
  const idle = new AbortController();
  const combined = AbortSignal.any([signal, idle.signal]);
  let idleTimer = setTimeout(() => idle.abort(), IDLE_TIMEOUT_MS);
  const touch = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => idle.abort(), IDLE_TIMEOUT_MS);
  };

  try {
    const request =
      config.protocol === "anthropic"
        ? anthropicRequest(config, system, messages, tools)
        : openaiRequest(config, system, messages, tools);

    let response: Response;
    try {
      response = await fetch(request.url, {
        method: "POST",
        headers: request.headers,
        body: JSON.stringify(request.body),
        signal: combined,
        cache: "no-store",
      });
    } catch (error) {
      if (signal.aborted) throw error;
      if (idle.signal.aborted) throw new LlmError("Нейросеть не ответила вовремя");
      throw new LlmError("Нет связи с нейросетью");
    }

    if (!response.ok || !response.body) {
      const raw = await response.text().catch(() => "");
      throw new LlmError(describeHttpError(response.status, raw), response.status);
    }

    const parse = config.protocol === "anthropic" ? anthropicParser() : openaiParser();
    let finished = false;
    try {
      for await (const data of sseData(response.body, touch)) {
        for (const event of parse(data)) {
          if (event.type === "done") {
            finished = true;
            yield event;
            return;
          }
          yield event;
        }
      }
    } catch (error) {
      if (signal.aborted) throw error;
      if (error instanceof LlmError) throw error;
      if (idle.signal.aborted) throw new LlmError("Нейросеть перестала отвечать");
      throw new LlmError("Связь с нейросетью оборвалась");
    }
    // Поток закрылся без явного конца — отдаём то, что успело прийти.
    if (!finished) yield { type: "done", truncated: false };
  } finally {
    clearTimeout(idleTimer);
  }
}

// ---------- Формат OpenAI (/chat/completions) ----------

function openaiRequest(config: LlmConfig, system: string, messages: LlmTurn[], tools?: LlmTool[]) {
  const plain = (parts: LlmPart[]) => parts.map((p) => (p.type === "text" ? p.text : "")).join("\n\n");
  return {
    url: `${config.baseUrl}/chat/completions`,
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: {
      model: config.model,
      stream: true,
      max_tokens: config.maxTokens,
      ...(tools && tools.length > 0
        ? {
            tools: tools.map((t) => ({
              type: "function",
              function: { name: t.name, description: t.description, parameters: t.parameters },
            })),
          }
        : {}),
      messages: [
        { role: "system", content: system },
        ...messages.flatMap((m): Record<string, unknown>[] => {
          if (m.role === "tool") {
            return m.results.map((r) => ({ role: "tool", tool_call_id: r.id, content: r.content }));
          }
          if (m.role === "assistant") {
            // Ответы ассистента — строкой: не все прокси принимают массив у assistant.
            return [
              {
                role: "assistant",
                content: plain(m.content) || (m.toolCalls?.length ? null : ""),
                ...(m.toolCalls?.length
                  ? {
                      tool_calls: m.toolCalls.map((c) => ({
                        id: c.id,
                        type: "function",
                        function: { name: c.name, arguments: c.arguments || "{}" },
                      })),
                    }
                  : {}),
              },
            ];
          }
          return [
            {
              role: "user",
              content: m.content.every((p) => p.type === "text")
                ? plain(m.content)
                : m.content.map((p) =>
                    p.type === "text"
                      ? { type: "text", text: p.text }
                      : {
                          type: "image_url",
                          image_url: { url: `data:${p.image.mediaType};base64,${p.image.base64}` },
                        },
                  ),
            },
          ];
        }),
      ],
    },
  };
}

// Вызовы инструментов приходят кусками (delta.tool_calls с index) — собираем.
// Состояние своё у каждого потока.
function openaiParser(): (data: string) => Generator<LlmEvent> {
  const calls = new Map<number, LlmToolCall>();
  let flushed = false;
  // Расход токенов: не все прокси его присылают — тогда учёт оценивает сам.
  let usage: LlmUsage | null = null;
  function* flushCalls(): Generator<LlmEvent> {
    if (flushed || calls.size === 0) return;
    flushed = true;
    const list = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c).filter((c) => c.name);
    if (list.length > 0) yield { type: "tool_calls", calls: list };
  }
  function* flushUsage(): Generator<LlmEvent> {
    if (!usage) return;
    const reported = usage;
    usage = null;
    yield { type: "usage", usage: reported };
  }
  return function* parseOpenAi(data: string): Generator<LlmEvent> {
    if (data === "[DONE]") {
      yield* flushCalls();
      yield* flushUsage();
      yield { type: "done", truncated: false };
      return;
    }
    const json = safeJson(data) as {
      error?: { message?: string } | string;
      usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; prompt_tokens_details?: { cached_tokens?: unknown } } | null;
      choices?: {
        delta?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
          tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
        };
        finish_reason?: string | null;
      }[];
    } | null;
    if (!json) return;
    if (json.error) throw new LlmError(apiErrorText(json.error));
    if (json.usage) usage = openaiUsage(json.usage) ?? usage;
    const choice = json.choices?.[0];
    if (!choice) return;
    const delta = choice.delta;
    if (delta?.reasoning_content || delta?.reasoning) yield { type: "thinking" };
    if (typeof delta?.content === "string" && delta.content) yield { type: "text", text: delta.content };
    for (const part of delta?.tool_calls ?? []) {
      const index = part.index ?? calls.size;
      const call = calls.get(index) ?? { id: "", name: "", arguments: "" };
      if (part.id) call.id = part.id;
      if (part.function?.name) call.name += part.function.name;
      if (part.function?.arguments) call.arguments += part.function.arguments;
      if (!call.id) call.id = `call_${index}`;
      calls.set(index, call);
    }
    if (choice.finish_reason) {
      yield* flushCalls();
      yield* flushUsage();
      yield { type: "done", truncated: choice.finish_reason === "length" || choice.finish_reason === "max_tokens" };
    }
  };
}

// prompt_tokens у OpenAI включает кэш (cached_tokens — его часть). Нули
// прокси присылает и «для галочки» — это не расход, а его отсутствие.
function openaiUsage(raw: {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  prompt_tokens_details?: { cached_tokens?: unknown };
}): LlmUsage | null {
  const prompt = Number(raw.prompt_tokens);
  const completion = Number(raw.completion_tokens);
  if (!Number.isFinite(prompt) || !Number.isFinite(completion) || prompt <= 0) return null;
  const cached = Math.min(prompt, Math.max(0, Number(raw.prompt_tokens_details?.cached_tokens) || 0));
  return { inputTokens: prompt - cached, outputTokens: Math.max(0, completion), cacheReadTokens: cached, cacheWriteTokens: 0 };
}

// ---------- Формат Anthropic (/messages) ----------

function anthropicRequest(config: LlmConfig, system: string, messages: LlmTurn[], tools?: LlmTool[]) {
  const parts = (content: LlmPart[]) =>
    content.map((p) =>
      p.type === "text"
        ? { type: "text", text: p.text }
        : { type: "image", source: { type: "base64", media_type: p.image.mediaType, data: p.image.base64 } },
    );
  return {
    url: `${config.baseUrl}/messages`,
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "x-api-key": config.apiKey,
      Authorization: `Bearer ${config.apiKey}`,
      "anthropic-version": "2023-06-01",
    },
    body: {
      model: config.model,
      stream: true,
      max_tokens: config.maxTokens,
      system,
      ...(tools && tools.length > 0
        ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) }
        : {}),
      messages: messages.map((m) => {
        if (m.role === "tool") {
          return {
            role: "user",
            content: m.results.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: r.content })),
          };
        }
        if (m.role === "assistant" && m.toolCalls?.length) {
          return {
            role: "assistant",
            content: [
              ...parts(m.content.filter((p) => p.type !== "text" || p.text.trim())),
              ...m.toolCalls.map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: parseArguments(c.arguments) })),
            ],
          };
        }
        return { role: m.role, content: parts(m.content) };
      }),
    },
  };
}

// Аргументы вызова — объект; кривой JSON от модели превращаем в пустой.
export function parseArguments(raw: string): Record<string, unknown> {
  const value = safeJson(raw || "{}");
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

// Конец ответа у Anthropic — message_stop; причину несёт message_delta перед ним.
// Состояние своё у каждого потока: ответы разным людям идут параллельно.
type AnthropicUsage = {
  input_tokens?: unknown;
  output_tokens?: unknown;
  cache_read_input_tokens?: unknown;
  cache_creation_input_tokens?: unknown;
};

function anthropicParser(): (data: string) => Generator<LlmEvent> {
  let truncated = false;
  const calls = new Map<number, LlmToolCall>();
  // message_start несёт вход и кэш, message_delta — выход (нарастающим итогом).
  const usage: LlmUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const count = (value: unknown) => (Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0);
  const take = (raw: AnthropicUsage | undefined) => {
    if (!raw) return;
    if (raw.input_tokens !== undefined) usage.inputTokens = count(raw.input_tokens);
    if (raw.output_tokens !== undefined) usage.outputTokens = count(raw.output_tokens);
    if (raw.cache_read_input_tokens !== undefined) usage.cacheReadTokens = count(raw.cache_read_input_tokens);
    if (raw.cache_creation_input_tokens !== undefined) usage.cacheWriteTokens = count(raw.cache_creation_input_tokens);
  };
  return function* parseAnthropic(data: string): Generator<LlmEvent> {
    const json = safeJson(data) as {
      type?: string;
      index?: number;
      error?: { message?: string };
      message?: { usage?: AnthropicUsage };
      usage?: AnthropicUsage;
      delta?: { type?: string; text?: string; stop_reason?: string; partial_json?: string };
      content_block?: { type?: string; id?: string; name?: string };
    } | null;
    if (!json) return;
    switch (json.type) {
      case "error":
        throw new LlmError(apiErrorText(json.error ?? "ошибка API"));
      case "message_start":
        take(json.message?.usage);
        return;
      case "content_block_start":
        if (json.content_block?.type === "thinking" || json.content_block?.type === "redacted_thinking") {
          yield { type: "thinking" };
        } else if (json.content_block?.type === "tool_use") {
          calls.set(json.index ?? calls.size, {
            id: json.content_block.id ?? `call_${calls.size}`,
            name: json.content_block.name ?? "",
            arguments: "",
          });
        }
        return;
      case "content_block_delta":
        if (json.delta?.type === "text_delta" && json.delta.text) yield { type: "text", text: json.delta.text };
        else if (json.delta?.type === "thinking_delta") yield { type: "thinking" };
        else if (json.delta?.type === "input_json_delta") {
          const call = calls.get(json.index ?? -1);
          if (call) call.arguments += json.delta.partial_json ?? "";
        }
        return;
      case "message_delta":
        take(json.usage);
        if (json.delta?.stop_reason === "max_tokens") truncated = true;
        return;
      case "message_stop": {
        const list = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c).filter((c) => c.name);
        if (list.length > 0) yield { type: "tool_calls", calls: list };
        if (usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens > 0) yield { type: "usage", usage: { ...usage } };
        yield { type: "done", truncated };
        return;
      }
    }
  };
}

// ---------- Общее ----------

// Строки data: из потока SSE (несколько data: подряд склеиваются через \n).
async function* sseData(body: ReadableStream<Uint8Array>, onBytes: () => void): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      onBytes();
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (line === "") {
          if (data.length > 0) {
            yield data.join("\n");
            data = [];
          }
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
        }
      }
    }
    const tail = buffer.trim();
    if (tail.startsWith("data:")) data.push(tail.slice(5).replace(/^ /, ""));
    if (data.length > 0) yield data.join("\n");
  } finally {
    reader.releaseLock();
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function apiErrorText(error: { message?: string } | string): string {
  const message = typeof error === "string" ? error : error.message;
  return message ? `Ошибка нейросети: ${message.slice(0, 200)}` : "Ошибка нейросети";
}

function describeHttpError(status: number, raw: string): string {
  if (status === 401 || status === 403) return "Нейросеть отклонила ключ доступа — проверьте KILIN_AI_API_KEY";
  if (status === 429) return "Нейросеть сейчас перегружена — попробуйте через минуту";
  if (status === 404) return "Модель или адрес API не найдены — проверьте настройки Kilin";
  if (status === 413) return "Сообщение слишком большое для нейросети";
  const json = safeJson(raw) as { error?: { message?: string } | string } | null;
  if (json?.error) return apiErrorText(json.error);
  if (status >= 500) return "Нейросеть временно недоступна";
  return `Нейросеть ответила ошибкой ${status}`;
}

// Список моделей API (/models — одинаковый у OpenAI- и Anthropic-совместимых).
// Кэш на 5 минут: меню открывают редко, а API не должен дёргаться зря.
let modelsCache: { at: number; models: string[] } | null = null;

export async function listModels(config: LlmConfig): Promise<string[]> {
  if (modelsCache && Date.now() - modelsCache.at < 5 * 60_000) return modelsCache.models;
  const response = await fetch(`${config.baseUrl}/models`, {
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "x-api-key": config.apiKey,
      "anthropic-version": "2023-06-01",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new LlmError(describeHttpError(response.status, await response.text().catch(() => "")), response.status);
  const json = (await response.json()) as { data?: { id?: unknown }[] };
  const models = [...new Set((json.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === "string"))].sort();
  modelsCache = { at: Date.now(), models };
  return models;
}
