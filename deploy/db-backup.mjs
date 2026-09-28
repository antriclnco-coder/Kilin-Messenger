#!/usr/bin/env node
/*
  Копия базы SQLite без остановки службы: встроенный механизм backup
  SQLite копирует базу целиком и согласованно, даже пока идут записи
  (обычный cp файла с журналом WAL может дать битую копию).

    node deploy/db-backup.mjs /opt/kilin/.data/kilin.db /var/backups/kilin/kilin-ДАТА.db

  Зовёт deploy/backup.sh (kilin-backup).
*/

import Database from "better-sqlite3";

const [source, target] = process.argv.slice(2);
if (!source || !target) {
  console.error("Использование: db-backup.mjs <база> <куда>");
  process.exit(2);
}

const db = new Database(source, { readonly: true, fileMustExist: true });
try {
  await db.backup(target);
  const check = new Database(target, { readonly: true });
  const result = check.pragma("quick_check", { simple: true });
  check.close();
  if (result !== "ok") throw new Error(`копия не прошла проверку: ${result}`);
} finally {
  db.close();
}
