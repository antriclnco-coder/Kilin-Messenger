#!/usr/bin/env bash
# Запуск Kilin на VDS: сайт (next start) + Telegram-бот поддержки одной командой.
# ./start.sh            — просто запустить
# REBUILD=1 ./start.sh  — пересобрать перед запуском (после обновления кода)

set -euo pipefail
cd "$(dirname "$0")"

# .env создаём один раз. Токен бота и id админа в репозитории не храним:
# при первом запуске их берём из окружения —
#   BOT_TOKEN=... BOT_ADMIN_ID=... ./start.sh
# или потом вписываем в .env руками.
if [ ! -f .env ]; then
  SECRET=$(node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")
  cat > .env <<EOF
BOT_TOKEN=${BOT_TOKEN:-}
BOT_ADMIN_ID=${BOT_ADMIN_ID:-}
BOT_SECRET=$SECRET
APP_URL=http://127.0.0.1:3000
PORT=3000
EOF
  chmod 600 .env
  echo "Создан .env"
fi

# Переменные из .env нужны и сайту (Next читает .env сам), и боту.
set -a
. ./.env
set +a

if [ ! -d node_modules ]; then
  echo "Ставим зависимости..."
  npm ci
fi

if [ ! -d .next ] || [ "${REBUILD:-0}" = "1" ]; then
  echo "Собираем..."
  npm run build
fi

# Без токена сайт работает, только сообщения поддержки не уходят в Telegram.
BOT_PID=""
if [ -n "${BOT_TOKEN:-}" ] && [ -n "${BOT_ADMIN_ID:-}" ]; then
  node bot/bot.mjs &
  BOT_PID=$!
else
  echo "В .env нет BOT_TOKEN или BOT_ADMIN_ID — бот поддержки не запущен"
fi

npm run start -- --port "${PORT:-3000}" &
NEXT_PID=$!

cleanup() {
  kill ${BOT_PID:+"$BOT_PID"} "$NEXT_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "Сайт: http://localhost:${PORT:-3000} (pid $NEXT_PID), бот pid ${BOT_PID:-нет}"
wait "$NEXT_PID"
