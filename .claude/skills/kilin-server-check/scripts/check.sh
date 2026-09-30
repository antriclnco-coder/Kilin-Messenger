#!/usr/bin/env bash
# Полная проверка сервера Kilin: ESLint, TypeScript, сборка Next.js,
# смоук-тест API (scripts/smoke-api.mjs) на временном сервере и перенос
# старой базы db.json в SQLite (scripts/smoke-migration.mjs) на втором.
#
#   bash .claude/skills/kilin-server-check/scripts/check.sh           # всё
#   bash .claude/skills/kilin-server-check/scripts/check.sh --quick   # без сборки и смоук-теста
#
# Временный сервер запускается из временной папки: его база (.data)
# создаётся там и удаляется в конце — локальная .data проекта не трогается.

set -euo pipefail

ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
cd "$ROOT"
QUICK=0
[ "${1:-}" = "--quick" ] && QUICK=1

WORK="$(mktemp -d "${TMPDIR:-/tmp}/kilin-check.XXXXXX")"
SERVER_PID=""
stop_server() {
  if [ -n "$SERVER_PID" ]; then
    pkill -P "$SERVER_PID" 2>/dev/null || true
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  SERVER_PID=""
}
cleanup() {
  stop_server
  rm -rf "$WORK"
}
trap cleanup EXIT

step() {
  local title="$1"
  shift
  printf '==> %s … ' "$title"
  if "$@" >"$WORK/step.log" 2>&1; then
    echo "ok"
  else
    echo "ОШИБКА"
    tail -n 60 "$WORK/step.log"
    exit 1
  fi
}

if [ ! -d node_modules ]; then
  step "Зависимости (npm ci)" npm ci --no-audit --no-fund
fi

step "ESLint" npm run -s lint
step "TypeScript" npm run -s typecheck

if [ "$QUICK" = 1 ]; then
  echo "Быстрая проверка пройдена (сборка и смоук-тест пропущены)."
  exit 0
fi

step "Сборка Next.js" env NEXT_TELEMETRY_DISABLED=1 npm run -s build

# Свободный порт: начиная с 3199.
PORT="${PORT:-3199}"
while curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; do PORT=$((PORT + 1)); done

BOT_SECRET="smoke-$(date +%s)"
# Свой TURN с временными логинами — смоук-тест сверяет подпись логина.
TURN_SECRET="smoke-turn-$RANDOM$RANDOM"
printf '==> Временный сервер на порту %s … ' "$PORT"
(
  cd "$WORK"
  exec env NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 BOT_SECRET="$BOT_SECRET" KILIN_DOCS_DIR="$ROOT/docs" \
    TURN_URLS="turn:127.0.0.1:3478?transport=udp,turn:127.0.0.1:3478?transport=tcp" TURN_SECRET="$TURN_SECRET" \
    node "$ROOT/node_modules/next/dist/bin/next" start "$ROOT" -H 127.0.0.1 -p "$PORT"
) >"$WORK/server.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 60); do
  curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break
  sleep 0.5
done
if ! curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
  echo "не поднялся"
  tail -n 60 "$WORK/server.log"
  exit 1
fi
echo "ok"

echo "==> Смоук-тест API"
if ! BASE_URL="http://127.0.0.1:$PORT" BOT_SECRET="$BOT_SECRET" TURN_SECRET="$TURN_SECRET" node scripts/smoke-api.mjs; then
  echo
  echo "Лог сервера (хвост):"
  tail -n 60 "$WORK/server.log"
  exit 1
fi

stop_server

# Перенос старой базы: сервер стартует в папке, где лежит только db.json.
MIGRATE="$WORK/migrate"
mkdir -p "$MIGRATE"
step "Старая база db.json" node scripts/smoke-migration.mjs prepare "$MIGRATE"
PORT=$((PORT + 1))
while curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; do PORT=$((PORT + 1)); done
printf '==> Сервер на старой базе, порт %s … ' "$PORT"
(
  cd "$MIGRATE"
  exec env NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 \
    node "$ROOT/node_modules/next/dist/bin/next" start "$ROOT" -H 127.0.0.1 -p "$PORT"
) >"$WORK/migrate.log" 2>&1 &
SERVER_PID=$!
for _ in $(seq 1 60); do
  curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break
  sleep 0.5
done
if ! curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
  echo "не поднялся"
  tail -n 60 "$WORK/migrate.log"
  exit 1
fi
echo "ok"

echo "==> Перенос в SQLite"
if ! BASE_URL="http://127.0.0.1:$PORT" node scripts/smoke-migration.mjs verify "$MIGRATE"; then
  echo
  echo "Лог сервера (хвост):"
  tail -n 60 "$WORK/migrate.log"
  exit 1
fi

echo
echo "Сервер: всё зелёное."
