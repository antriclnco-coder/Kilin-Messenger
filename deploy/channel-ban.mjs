#!/usr/bin/env node
/*
  Модерация каналов: заблокировать канал администрацией (пропадает из поиска,
  ссылки и списков, посты не отдаются, писать нельзя) или вернуть его.

    node deploy/channel-ban.mjs <@имя | id чата> [причина…] [--db путь]
    node deploy/channel-ban.mjs <@имя | id чата> --unban [--db путь]
    node deploy/channel-ban.mjs --list [--db путь]

  База по умолчанию — /opt/kilin/.data/kilin.db. Жалобы приходят админу в
  телеграм (`Канал: … (@имя)`); решение о блокировке принимает человек.
  Подписчики заблокированного канала могут из него выйти.
*/

import Database from "better-sqlite3";

const args = process.argv.slice(2);
const dbAt = args.indexOf("--db");
const path = dbAt >= 0 ? args[dbAt + 1] : "/opt/kilin/.data/kilin.db";
const rest = args.filter((arg, index) => arg !== "--db" && args[index - 1] !== "--db");
const unban = rest.includes("--unban");
const list = rest.includes("--list");
const positional = rest.filter((arg) => !arg.startsWith("--"));

if (!list && positional.length === 0) {
  console.error("Использование: channel-ban.mjs <@имя | id чата> [причина…] | --unban | --list [--db путь]");
  process.exit(2);
}

const db = new Database(path, { fileMustExist: true });
try {
  if (list) {
    const rows = db
      .prepare(
        `SELECT c.id, ch.username, c.title, ch.banned_reason FROM channels ch JOIN chats c ON c.id = ch.chat_id WHERE ch.banned = 1`,
      )
      .all();
    if (rows.length === 0) console.log("Заблокированных каналов нет.");
    for (const row of rows) {
      console.log(`${row.id}  ${row.username ? `@${row.username}` : "(частный)"}  «${row.title}»  — ${row.banned_reason ?? "без причины"}`);
    }
  } else {
    const target = positional[0].replace(/^@/, "");
    const row = db
      .prepare(
        `SELECT c.id, ch.username, c.title FROM channels ch JOIN chats c ON c.id = ch.chat_id WHERE c.id = ? OR ch.username = ? COLLATE NOCASE`,
      )
      .get(target, target);
    if (!row) {
      console.error(`Канал «${positional[0]}» не найден.`);
      process.exit(1);
    }
    const reason = positional.slice(1).join(" ").trim() || null;
    db.prepare("UPDATE channels SET banned = ?, banned_reason = ? WHERE chat_id = ?").run(unban ? 0 : 1, unban ? null : reason, row.id);
    console.log(`${unban ? "Разблокирован" : "Заблокирован"}: ${row.id} ${row.username ? `@${row.username}` : ""} «${row.title}»`);
  }
} finally {
  db.close();
}
