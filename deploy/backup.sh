#!/usr/bin/env bash
# Копия базы Kilin: .data/db.json → $BACKUP_DIR/db-ГГГГММДД-ЧЧММ.json.gz,
# хранятся 14 последних. Запускается таймером kilin-backup.timer раз в сутки.

set -euo pipefail
APP_DIR="${APP_DIR:-/opt/kilin}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/kilin}"
DB="$APP_DIR/.data/db.json"

[ -f "$DB" ] || { echo "нет $DB — копировать нечего"; exit 0; }
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
gzip -c "$DB" > "$BACKUP_DIR/db-$(date +%Y%m%d-%H%M).json.gz"
ls -1t "$BACKUP_DIR"/db-*.json.gz | tail -n +15 | xargs -r rm -f
echo "копия базы: $(ls -1t "$BACKUP_DIR"/db-*.json.gz | head -n1)"
