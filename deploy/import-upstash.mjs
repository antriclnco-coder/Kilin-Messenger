#!/usr/bin/env node
/*
  Перенос базы со старого хостинга (Vercel + Upstash Redis) на свой сервер.

  Вся база Kilin лежит в Redis одним JSON под ключом kilin:db. Скрипт
  забирает его и пишет в .data/db.json; старый файл, если был, сохраняется
  рядом как db.json.before-import-<время>. При запуске служба переносит
  db.json в SQLite (.data/kilin.db) — если та ещё пуста. Пользователи, пароли, сессии
  (iOS-приложение останется в аккаунте), чаты, сообщения и токены APNs
  переезжают как есть.

  Запуск на сервере (адрес и токен — Upstash → база → REST API, или
  Vercel → Settings → Environment Variables):

    cd /opt/kilin
    systemctl stop kilin-api
    UPSTASH_REDIS_REST_URL=https://... UPSTASH_REDIS_REST_TOKEN=... \
      sudo -u kilin -E node deploy/import-upstash.mjs
    systemctl start kilin-api

  Эти переменные в .env не нужны: сервер работает только с локальной SQLite.
*/

import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const url = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/+$/, "");
const token = process.env.UPSTASH_REDIS_REST_TOKEN;
if (!url || !token) {
  console.error("Нужны UPSTASH_REDIS_REST_URL и UPSTASH_REDIS_REST_TOKEN");
  process.exit(1);
}

const response = await fetch(url, {
  method: "POST",
  headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  body: JSON.stringify(["GET", "kilin:db"]),
});
if (!response.ok) {
  console.error(`Upstash ответил ${response.status}: ${await response.text()}`);
  process.exit(1);
}
const { result } = await response.json();
if (!result) {
  console.error("В Redis нет ключа kilin:db — переносить нечего");
  process.exit(1);
}

const db = JSON.parse(result);
const dataDir = path.join(process.cwd(), ".data");
const file = path.join(dataDir, "db.json");
await mkdir(dataDir, { recursive: true });
try {
  await stat(file);
  const backup = `${file}.before-import-${Date.now()}`;
  await rename(file, backup);
  console.log(`Прежняя база сохранена: ${backup}`);
} catch {
  // Файла ещё не было.
}
const tmp = `${file}.tmp`;
await writeFile(tmp, JSON.stringify(db, null, 2));
await rename(tmp, file);

const count = (key) => (Array.isArray(db[key]) ? db[key].length : 0);
console.log(
  `Готово: ${file}\n` +
    `пользователей ${count("users")}, чатов ${count("chats")}, сообщений ${count("messages")}, ` +
    `сессий ${count("sessions")}, токенов APNs ${count("apnsTokens")}`,
);
