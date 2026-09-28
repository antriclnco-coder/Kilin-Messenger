#!/usr/bin/env node
/*
  Сколько стоит Kilin: затраты на нейросеть по таблице ai_usage
  (по строке на каждый ответ, пишет src/lib/ai-usage.ts).

    node deploy/ai-usage.mjs [база] [--days 30]

  База по умолчанию — /opt/kilin/.data/kilin.db, период — 30 дней. Стоимость —
  оценка по прайсу (без рассуждений модели, если API не сообщил токены:
  такие ответы помечены «оценка»), в рубли — по курсу KILIN_FX_RUB (84).
  Нужна, чтобы взять цену Kilin Plus из реальных цифр, а не из расчёта.
*/

import Database from "better-sqlite3";

const args = process.argv.slice(2);
const daysAt = args.indexOf("--days");
const days = daysAt >= 0 ? Number(args[daysAt + 1]) : 30;
if (!Number.isFinite(days) || days <= 0) {
  console.error("Использование: ai-usage.mjs [база] [--days N]");
  process.exit(2);
}
const path = args.find((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--days") ?? "/opt/kilin/.data/kilin.db";
const fx = Number(process.env.KILIN_FX_RUB) > 0 ? Number(process.env.KILIN_FX_RUB) : 84;
const since = Date.now() - days * 86_400_000;

const rub = (micro) => ((micro / 1_000_000) * fx).toFixed(2);
const db = new Database(path, { readonly: true, fileMustExist: true });

try {
  const total = db
    .prepare(
      `SELECT COUNT(*) AS answers, COUNT(DISTINCT user_id) AS users, COALESCE(SUM(cost_micro_usd), 0) AS cost,
              COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output,
              COALESCE(SUM(cache_read_tokens), 0) AS cached, COALESCE(SUM(tool_calls), 0) AS tools,
              COALESCE(SUM(estimated), 0) AS estimated
       FROM ai_usage WHERE created_at >= ?`,
    )
    .get(since);

  console.log(`Kilin за ${days} дн. (курс ${fx} ₽/$, оценка по прайсу)`);
  if (total.answers === 0) {
    console.log("Пока нет данных: ответов Kilin не было или сервер ещё не обновлён.");
    process.exit(0);
  }
  console.log(`  ответов: ${total.answers}, людей: ${total.users}, вызовов интернета: ${total.tools}`);
  console.log(`  токены: вход ${total.input}, кэш ${total.cached}, выход ${total.output}; оценкой посчитано ответов: ${total.estimated}`);
  console.log(`  затраты: $${(total.cost / 1_000_000).toFixed(2)} ≈ ${rub(total.cost)} ₽`);
  console.log(`  в среднем: ${rub(total.cost / total.answers)} ₽ на ответ, ${rub(total.cost / total.users)} ₽ на человека`);

  const perUser = db
    .prepare(
      `SELECT u.username AS username, COUNT(*) AS answers, SUM(a.cost_micro_usd) AS cost
       FROM ai_usage a JOIN users u ON u.id = a.user_id
       WHERE a.created_at >= ? GROUP BY a.user_id ORDER BY cost DESC`,
    )
    .all(since);
  const costs = perUser.map((row) => row.cost).sort((a, b) => a - b);
  const at = (share) => costs[Math.min(costs.length - 1, Math.floor(costs.length * share))];
  console.log(`  по людям: медиана ${rub(at(0.5))} ₽, 90-й процентиль ${rub(at(0.9))} ₽, максимум ${rub(costs[costs.length - 1])} ₽`);

  console.log("\nМодели:");
  for (const row of db
    .prepare(`SELECT model, COUNT(*) AS answers, SUM(cost_micro_usd) AS cost FROM ai_usage WHERE created_at >= ? GROUP BY model ORDER BY cost DESC`)
    .all(since)) {
    console.log(`  ${row.model}: ${row.answers} ответов, ${rub(row.cost)} ₽`);
  }

  console.log("\nСамые затратные (топ 10):");
  for (const row of perUser.slice(0, 10)) {
    console.log(`  @${row.username ?? "—"}: ${row.answers} ответов, ${rub(row.cost)} ₽`);
  }
} finally {
  db.close();
}
