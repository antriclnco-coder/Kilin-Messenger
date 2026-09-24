#!/usr/bin/env bash
# Запуск Kilin на VDS: сайт (next start) + Telegram-бот поддержки одной командой.
# ./start.sh            — просто запустить
# REBUILD=1 ./start.sh  — пересобрать перед запуском (после обновления кода)

set -euo pipefail
cd "$(dirname "$0")"

# .env с секретами создаём один раз; токен и id админа уже вписаны.
if [ ! -f .env ]; then
  SECRET=$(node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))")
  cat > .env <<EOF
BOT_TOKEN=8843348979:AAF4uTLkW-ljW4VflLuoMIYnjifu6tnCUms
BOT_ADMIN_ID=8043045849
BOT_SECRET=$SECRET
APP_URL=http://127.0.0.1:3000
PORT=3000
EOF
  chmod 600 .env
  echo "Создан .env с секретами"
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

node bot/bot.mjs &
BOT_PID=$!

npm run start -- --port "${PORT:-3000}" &
NEXT_PID=$!

cleanup() {
  kill "$BOT_PID" "$NEXT_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "Сайт: http://localhost:${PORT:-3000} (pid $NEXT_PID), бот pid $BOT_PID"
wait "$NEXT_PID"
