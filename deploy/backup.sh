#!/usr/bin/env bash
# Копия базы Kilin: .data/kilin.db → $BACKUP_DIR/kilin-ГГГГММДД-ЧЧММ.db.gz,
# хранятся 14 последних. Запускается таймером kilin-backup.timer раз в сутки
# и перед каждым обновлением (update.sh).
#
# Копия снимается средствами SQLite (deploy/db-backup.mjs) — служба не
# останавливается. Если база ещё старая (db.json, до переноса в SQLite),
# копируется она.

set -euo pipefail
APP_DIR="${APP_DIR:-/opt/kilin}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/kilin}"
DB="$APP_DIR/.data/kilin.db"
LEGACY="$APP_DIR/.data/db.json"
STAMP="$(date +%Y%m%d-%H%M)"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

if [ -f "$LEGACY" ]; then
  gzip -c "$LEGACY" > "$BACKUP_DIR/db-$STAMP.json.gz"
  echo "копия старой базы: $BACKUP_DIR/db-$STAMP.json.gz"
fi

if [ -f "$DB" ]; then
  TMP="$BACKUP_DIR/.kilin-$STAMP.db"
  (cd "$APP_DIR" && node deploy/db-backup.mjs "$DB" "$TMP")
  gzip -c "$TMP" > "$BACKUP_DIR/kilin-$STAMP.db.gz"
  rm -f "$TMP"
  echo "копия базы: $BACKUP_DIR/kilin-$STAMP.db.gz"
elif [ ! -f "$LEGACY" ]; then
  echo "нет $DB — копировать нечего"
  exit 0
fi

# Храним 14 последних копий каждого вида (ls без файлов — не ошибка).
for pattern in 'kilin-*.db.gz' 'db-*.json.gz'; do
  (ls -1t "$BACKUP_DIR"/$pattern 2>/dev/null || true) | tail -n +15 | xargs -r rm -f
done
