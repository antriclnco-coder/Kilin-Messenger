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
  «модель думает», конец (с причиной) — дальше runner не знает, какой
  протокол был.
*/

export type LlmImage = { mediaType: string; base64: string };
export type LlmPart = { type: "text"; text: string } | { type: "image"; image: LlmImage };
export type LlmMessage = { role: "user" | "assistant"; content: LlmPart[] };

export type LlmEvent =
  | { type: "text"; text: string }
  | { type: "thinking" }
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
  messages: LlmMessage[],
  signal: AbortSignal,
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
        ? anthropicRequest(config, system, messages)
        : openaiRequest(config, system, messages);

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

    const parse = config.protocol === "anthropic" ? anthropicParser() : parseOpenAi;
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

function openaiRequest(config: LlmConfig, system: string, messages: LlmMessage[]) {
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
      messages: [
        { role: "system", content: system },
        ...messages.map((m) => ({
          role: m.role,
          // Ответы ассистента — строкой: не все прокси принимают массив у assistant.
          content:
            m.role === "assistant" || m.content.every((p) => p.type === "text")
              ? m.content.map((p) => (p.type === "text" ? p.text : "")).join("\n\n")
              : m.content.map((p) =>
                  p.type === "text"
                    ? { type: "text", text: p.text }
                    : {
                        type: "image_url",
                        image_url: { url: `data:${p.image.mediaType};base64,${p.image.base64}` },
                      },
                ),
        })),
      ],
    },
  };
}

function* parseOpenAi(data: string): Generator<LlmEvent> {
  if (data === "[DONE]") {
    yield { type: "done", truncated: false };
    return;
  }
  const json = safeJson(data) as {
    error?: { message?: string } | string;
    choices?: {
      delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null };
      finish_reason?: string | null;
    }[];
  } | null;
  if (!json) return;
  if (json.error) throw new LlmError(apiErrorText(json.error));
  const choice = json.choices?.[0];
  if (!choice) return;
  const delta = choice.delta;
  if (delta?.reasoning_content || delta?.reasoning) yield { type: "thinking" };
  if (typeof delta?.content === "string" && delta.content) yield { type: "text", text: delta.content };
  if (choice.finish_reason) {
    yield { type: "done", truncated: choice.finish_reason === "length" || choice.finish_reason === "max_tokens" };
  }
}

// ---------- Формат Anthropic (/messages) ----------

function anthropicRequest(config: LlmConfig, system: string, messages: LlmMessage[]) {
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
      messages: messages.map((m) => ({
        role: m.role,
        content: m.content.map((p) =>
          p.type === "text"
            ? { type: "text", text: p.text }
            : { type: "image", source: { type: "base64", media_type: p.image.mediaType, data: p.image.base64 } },
        ),
      })),
    },
  };
}

// Конец ответа у Anthropic — message_stop; причину несёт message_delta перед ним.
// Состояние своё у каждого потока: ответы разным людям идут параллельно.
function anthropicParser(): (data: string) => Generator<LlmEvent> {
  let truncated = false;
  return function* parseAnthropic(data: string): Generator<LlmEvent> {
    const json = safeJson(data) as {
      type?: string;
      error?: { message?: string };
      delta?: { type?: string; text?: string; stop_reason?: string };
      content_block?: { type?: string };
    } | null;
    if (!json) return;
    switch (json.type) {
      case "error":
        throw new LlmError(apiErrorText(json.error ?? "ошибка API"));
      case "content_block_start":
        if (json.content_block?.type === "thinking" || json.content_block?.type === "redacted_thinking") {
          yield { type: "thinking" };
        }
        return;
      case "content_block_delta":
        if (json.delta?.type === "text_delta" && json.delta.text) yield { type: "text", text: json.delta.text };
        else if (json.delta?.type === "thinking_delta") yield { type: "thinking" };
        return;
      case "message_delta":
        if (json.delta?.stop_reason === "max_tokens") truncated = true;
        return;
      case "message_stop":
        yield { type: "done", truncated };
        return;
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
