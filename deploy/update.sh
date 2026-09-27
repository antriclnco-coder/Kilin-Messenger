#!/usr/bin/env bash
# Обновление сервера Kilin до свежего main: код, сборка, перезапуск.
#   bash /opt/kilin/deploy/update.sh
# База (.data) и настройки (.env) не трогаются, перед обновлением
# делается копия базы. Во время сборки API может ненадолго не отвечать.

set -euo pipefail
APP_DIR=/opt/kilin
APP_USER=kilin
BRANCH="${BRANCH:-main}"

[ "$(id -u)" = 0 ] || { echo "запустите от root" >&2; exit 1; }

APP_DIR="$APP_DIR" BACKUP_DIR=/var/backups/kilin /usr/local/bin/kilin-backup || true

git -C "$APP_DIR" fetch origin "$BRANCH"
git -C "$APP_DIR" checkout -q "$BRANCH"
git -C "$APP_DIR" reset -q --hard "origin/$BRANCH"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"

sudo -u "$APP_USER" -H env PATH=/usr/bin:/bin NEXT_TELEMETRY_DISABLED=1 \
  bash -c "cd '$APP_DIR' && npm ci --no-audit --no-fund && npm run build"
install -m 755 "$APP_DIR/deploy/backup.sh" /usr/local/bin/kilin-backup
# Настройки TURN для звонков: coturn перезапускается, только если они поменялись.
APP_DIR="$APP_DIR" bash "$APP_DIR/deploy/turn-setup.sh" || echo "Настройка coturn не удалась — звонки через мобильную сеть могут не соединяться" >&2

systemctl restart kilin-api
systemctl is-enabled --quiet kilin-bot 2>/dev/null && systemctl restart kilin-bot

for _ in $(seq 1 30); do
  curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1 && { echo "Обновлено: $(git -C "$APP_DIR" log -1 --format='%h %s')"; exit 0; }
  sleep 1
done
echo "API не ответил после перезапуска: journalctl -u kilin-api -n 100" >&2
exit 1
