#!/usr/bin/env node
/*
  Проверка переноса старой базы (.data/db.json) в SQLite.

    node scripts/smoke-migration.mjs prepare <папка>   # пишет <папка>/.data/db.json
    BASE_URL=http://127.0.0.1:3200 node scripts/smoke-migration.mjs verify <папка>

  prepare кладёт базу старого формата: два человека с паролями, личка с
  текстом, фото, ответом, реакцией и отметками прочтения, группа,
  «Избранное», отложенное сообщение, папка, контакт, блокировка.
  Сервер, запущенный из <папки>, переносит её при первом запросе; verify
  проверяет перенесённое через API и то, что db.json сохранён копией.
  Запускает check.sh (kilin-server-check) — вручную обычно не нужно.
*/

import { randomBytes, scryptSync } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const [mode, dir] = process.argv.slice(2);
if (!["prepare", "verify"].includes(mode) || !dir) {
  console.error("Использование: smoke-migration.mjs prepare|verify <папка>");
  process.exit(2);
}
const dataDir = path.join(dir, ".data");

const PNG_1x1 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const PASSWORD = "migration-password";
const now = Date.now();
const minute = 60_000;

function user(id, username, firstName) {
  const salt = randomBytes(16).toString("hex");
  return {
    id,
    email: `${username}@example.test`,
    passwordHash: scryptSync(PASSWORD, salt, 32).toString("hex"),
    salt,
    username,
    firstName,
    lastName: "",
    phone: null,
    createdAt: now - 100 * minute,
    lastSeenAt: now - 50 * minute,
    bio: "",
    avatar: null,
    emoji: null,
    color: null,
    gradient: null,
  };
}

if (mode === "prepare") {
  const anna = user("u-anna", "anna_m", "Анна");
  const boris = user("u-boris", "boris_m", "Борис");
  const dm = "dm:u-anna:u-boris";
  const legacy = {
    users: [anna, boris],
    sessions: [],
    chats: [
      { id: dm, kind: "dm", members: ["u-anna", "u-boris"], startedBy: ["u-anna"], mutedBy: ["u-boris"], pinnedMessageIds: ["m2"] },
      {
        id: "grp:legacy",
        kind: "group",
        members: ["u-anna", "u-boris"],
        title: "Старая группа",
        adminIds: ["u-anna"],
        createdBy: "u-anna",
        createdAt: now - 90 * minute,
      },
      { id: "saved:u-anna", kind: "saved", members: ["u-anna"], createdAt: now - 90 * minute },
      // Старые записи без kind — личные чаты; пустые — отбрасываются.
      { id: "broken", members: [] },
    ],
    messages: [
      { id: "m1", chatId: dm, senderId: "u-anna", text: "Привет, Борис", timestamp: now - 40 * minute, readBy: ["u-boris"], reactions: [{ emoji: "👍", userId: "u-boris" }] },
      {
        id: "m2",
        chatId: dm,
        senderId: "u-boris",
        text: "",
        timestamp: now - 30 * minute,
        readBy: ["u-anna"],
        reactions: [],
        attachment: { kind: "image", dataUrl: PNG_1x1, name: "фото.png", width: 1, height: 1 },
      },
      { id: "m3", chatId: dm, senderId: "u-boris", text: "Ответ на привет", timestamp: now - 20 * minute, readBy: [], reactions: [], replyTo: "m1", edited: true },
      { id: "m4", chatId: dm, senderId: "u-boris", text: "Ещё одно", timestamp: now - 10 * minute, readBy: [], reactions: [] },
      { id: "g1", chatId: "grp:legacy", senderId: "u-anna", text: "Всем привет", timestamp: now - 15 * minute, readBy: ["u-boris"], reactions: [] },
      { id: "s1", chatId: "saved:u-anna", senderId: "u-anna", text: "Заметка", timestamp: now - 5 * minute, readBy: [], reactions: [] },
      // Сообщение из несуществующего чата — пропускается.
      { id: "orphan", chatId: "нет-такого", senderId: "u-anna", text: "?", timestamp: now, readBy: [], reactions: [] },
    ],
    scheduled: [{ id: "sch1", chatId: dm, senderId: "u-anna", text: "Позже", sendAt: now + 60 * minute, createdAt: now }],
    userPrefs: [{ userId: "u-anna", pinnedChats: ["grp:legacy"], folders: [{ id: "work", name: "Работа", emoji: null, chatIds: ["grp:legacy"] }] }],
    contacts: [{ userId: "u-anna", contactId: "u-boris", createdAt: now }],
    blocks: [],
    reports: [],
    apnsTokens: [],
    pushSubscriptions: [],
  };
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path.join(dataDir, "db.json"), JSON.stringify(legacy));
  console.log(`Старая база записана: ${path.join(dataDir, "db.json")}`);
  process.exit(0);
}

/* ----- verify ----- */

const BASE_URL = (process.env.BASE_URL ?? "http://127.0.0.1:3200").replace(/\/$/, "");
let passed = 0;
const failures = [];
function check(name, condition, details = "") {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failures.push(name);
    console.log(`  ✗ ${name}${details ? ` — ${details}` : ""}`);
  }
}

async function call(method, route, { token, body } = {}) {
  const response = await fetch(BASE_URL + route, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  let json = null;
  try {
    json = JSON.parse(buffer.toString("utf8"));
  } catch {
    // файл
  }
  return { status: response.status, json, buffer, headers: response.headers };
}

async function signIn(username) {
  const result = await call("POST", "/api/auth/signin", { body: { email: `${username}@example.test`, password: PASSWORD } });
  return result.json?.session ?? null;
}

const seg = encodeURIComponent;
const dm = "dm:u-anna:u-boris";

console.log(`Перенос db.json → SQLite: ${BASE_URL}\n`);

const anna = await signIn("anna_m");
const boris = await signIn("boris_m");
check("старые пароли подходят после переноса", Boolean(anna && boris));

const files = readdirSync(dataDir);
check("база SQLite создана", files.includes("kilin.db"), files.join(", "));
check("db.json сохранён копией", !files.includes("db.json") && files.some((f) => f.startsWith("db.json.migrated-")), files.join(", "));

if (anna && boris) {
  const annaList = (await call("GET", "/api/chats", { token: anna })).json;
  const annaChats = annaList?.chats ?? [];
  const annaDm = annaChats.find((c) => c.id === dm);
  check("личный чат на месте", annaDm?.name === "boris_m");
  check("непрочитанные у Анны: два новых от Бориса", annaDm?.unread === 2, `unread ${annaDm?.unread}`);
  check("своё последнее не прочитано — отметки перенесены по порядку", annaDm?.lastMessage?.isOwn === false);
  check("группа на месте и закреплена", annaChats.find((c) => c.id === "grp:legacy")?.pinned === true);
  check("папка перенесена", annaList?.folders?.[0]?.name === "Работа" && annaList.folders[0].chatIds.includes("grp:legacy"));
  check("битый чат пропущен", !annaChats.some((c) => c.id === "broken"));

  const borisDm = (await call("GET", "/api/chats", { token: boris })).json?.chats?.find((c) => c.id === dm);
  check("у Бориса чат без звука, как было", borisDm?.muted === true);
  check("у Бориса всё прочитано", borisDm?.unread === 0, `unread ${borisDm?.unread}`);

  const feed = (await call("GET", `/api/chats/${seg(dm)}/messages`, { token: anna })).json;
  const byId = new Map((feed?.messages ?? []).map((m) => [m.id, m]));
  check("все сообщения лички перенесены по порядку", (feed?.messages ?? []).map((m) => m.id).join(",") === "m1,m2,m3,m4");
  check("total считает все сообщения", feed?.total === 4, `total ${feed?.total}`);
  check("своё первое прочитано собеседником", byId.get("m1")?.read === true);
  check("реакция перенесена", byId.get("m1")?.reactions?.[0]?.emoji === "👍" && byId.get("m1").reactions[0].count === 1);
  check("ответ-цитата перенесена", byId.get("m3")?.reply?.id === "m1" && byId.get("m3").edited === true);
  check("закреп перенесён", feed?.pinned?.[0]?.id === "m2");
  check("отложенное перенесено", feed?.scheduled?.[0]?.id === "sch1");
  const photo = byId.get("m2")?.attachment;
  check("фото — с размерами", photo?.kind === "image" && photo.width === 1);
  if (photo) {
    const media = await call("GET", photo.url, { token: boris });
    const original = Buffer.from(PNG_1x1.split(",")[1], "base64");
    check("байты фото совпадают с исходными", media.status === 200 && media.buffer.equals(original));
    check("тип файла сохранён", media.headers.get("content-type") === "image/png");
  }

  const limited = (await call("GET", `/api/chats/${seg(dm)}/messages?limit=2`, { token: anna })).json;
  check("limit отдаёт последние N", limited?.messages?.map((m) => m.id).join(",") === "m3,m4" && limited.total === 4);

  await call("GET", `/api/chats/${seg(dm)}/messages?read=1`, { token: anna });
  const afterRead = (await call("GET", "/api/chats", { token: anna })).json?.chats?.find((c) => c.id === dm);
  check("read=1 гасит непрочитанные", afterRead?.unread === 0);
  const borisView = (await call("GET", `/api/chats/${seg(dm)}/messages`, { token: boris })).json;
  check("и собеседник видит «прочитано»", borisView?.messages?.find((m) => m.id === "m4")?.read === true);

  const contacts = (await call("GET", "/api/contacts", { token: anna })).json?.contacts ?? [];
  check("контакт перенесён", contacts.some((c) => c.username === "boris_m"));

  const search = (await call("GET", `/api/chats/${seg(dm)}/search?q=${seg("ПРИВЕТ")}`, { token: boris })).json?.results ?? [];
  check("поиск по кириллице без учёта регистра", search.length === 2 && search[0].id === "m3", JSON.stringify(search.map((r) => r.id)));
}

check("сервер создал базу там, где запущен", existsSync(path.join(dataDir, "kilin.db")));

console.log(`\nИтог: ${passed} прошло, ${failures.length} упало`);
if (failures.length > 0) {
  for (const name of failures) console.log(`  — ${name}`);
  process.exit(1);
}
