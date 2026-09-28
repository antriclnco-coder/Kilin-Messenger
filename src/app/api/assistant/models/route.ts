import { getUserFromRequest } from "@/lib/auth";
import { LlmError, listModels, llmConfig } from "@/lib/assistant-llm";
import { prefsOf, upsertPrefs } from "@/lib/chat-extras";
import { write } from "@/lib/db";

/*
  Скрытое меню iOS (5 нажатий на версию): модель, которой отвечает Kilin.
  GET  → { models, current, default } — список берётся из API нейросети.
  POST { model: string | null } — выбрать (null — вернуть модель по умолчанию).
  Выбор хранится у пользователя и действует на все его устройства.
*/

export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });
  const config = llmConfig();
  if (!config) return Response.json({ error: "На сервере нет ключа KILIN_AI_API_KEY" }, { status: 503 });

  let models: string[];
  try {
    models = await listModels(config);
  } catch (error) {
    const message = error instanceof LlmError ? error.message : "Не удалось получить список моделей";
    return Response.json({ error: message }, { status: 502 });
  }
  return Response.json({
    models,
    current: prefsOf(user.id).assistantModel ?? null,
    default: config.model,
  });
}

async function setModel(userId: string, model: string | null) {
  write(() => {
    const prefs = { ...prefsOf(userId) };
    if (model) prefs.assistantModel = model;
    else delete prefs.assistantModel;
    upsertPrefs(prefs);
  });
}

export async function POST(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) return Response.json({ error: "Требуется вход" }, { status: 401 });

  let body: { model?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Некорректный запрос" }, { status: 400 });
  }
  const model = typeof body.model === "string" ? body.model.trim() : null;
  if (model !== null && (!model || model.length > 200)) {
    return Response.json({ error: "Некорректная модель" }, { status: 400 });
  }
  // Только модель из списка API: произвольная строка сломала бы ответы Kilin
  // (или включила бы модель, которую никто не выбирал).
  if (model !== null) {
    const config = llmConfig();
    if (!config) return Response.json({ error: "На сервере нет ключа KILIN_AI_API_KEY" }, { status: 503 });
    let models: string[];
    try {
      models = await listModels(config);
    } catch (error) {
      const message = error instanceof LlmError ? error.message : "Не удалось получить список моделей";
      return Response.json({ error: message }, { status: 502 });
    }
    if (!models.includes(model)) {
      return Response.json({ error: "Такой модели нет в списке нейросети" }, { status: 400 });
    }
  }
  await setModel(user.id, model);
  return Response.json({ ok: true });
}
