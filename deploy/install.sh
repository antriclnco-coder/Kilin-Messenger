#!/usr/bin/env bash
# Установка сервера Kilin на чистый Ubuntu (проверено под 24.04/26.04).
# Запускать от root. Повторный запуск безопасен: ничего не ломает,
# .env и база сохраняются, код и настройки обновляются.
#
#   GITHUB_TOKEN=ghp_... bash install.sh
#
# Что ставит:
#   - Node.js (20+), сборку API в /opt/kilin, службу kilin-api (порт 3000,
#     только localhost);
#   - Caddy — HTTPS с сертификатом Let's Encrypt, проксирует на API;
#   - coturn — свой TURN для звонков через мобильные сети;
#   - Telegram-бота для жалоб и сообщений от имени Kilin (служба kilin-bot),
#     если в .env есть токен;
#   - ежедневную копию базы в /var/backups/kilin (14 последних).
#
# Переменные (все необязательные, кроме токена для приватного репозитория):
#   GITHUB_TOKEN  токен GitHub с правом чтения репозитория
#   DOMAIN        домен сервера (по умолчанию 13-143-134-118.sslip.io)
#   BRANCH        ветка (main)
#   APNS_KEY, APNS_KEY_ID, APNS_TEAM_ID, APNS_BUNDLE_ID, BOT_TOKEN,
#   BOT_ADMIN_ID, METERED_TURN_*, CLOUDFLARE_TURN_*, KILIN_AI_API_KEY,
#   KILIN_AI_BASE_URL, KILIN_AI_MODEL, KILIN_AI_PROTOCOL
#                 если заданы — записываются в .env (APNS_KEY можно
#                 многострочным, как в файле .p8)
#   UPSTASH_REDIS_REST_URL, UPSTASH_REDIS_REST_TOKEN
#                 если заданы и базы на сервере ещё нет — база переносится
#                 из Upstash (в .env они не пишутся)

set -euo pipefail

DOMAIN="${DOMAIN:-13-143-134-118.sslip.io}"
BRANCH="${BRANCH:-main}"
REPO="github.com/antriclnco-coder/Kilin-Messenger.git"
APP_DIR=/opt/kilin
APP_USER=kilin
BACKUP_DIR=/var/backups/kilin

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[31mОшибка: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "запустите от root"
export DEBIAN_FRONTEND=noninteractive

say "Пакеты системы"
apt-get update -q
# build-essential и python3 — запасной путь сборки драйвера SQLite (better-sqlite3),
# если готовый бинарник под эту версию Node скачать не выйдет; sqlite3 — смотреть копии базы.
apt-get install -y -q git curl ca-certificates gnupg caddy coturn build-essential python3 sqlite3

# Нужен системный Node.js в /usr/bin: node из nvm или /root службе,
# работающей от пользователя kilin, не виден.
NODE_BIN=/usr/bin/node
NPM_BIN=/usr/bin/npm
node_major() {
  local v
  v=$("$NODE_BIN" -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/')
  echo "${v:-0}"
}
if [ "$(node_major)" -lt 20 ] || [ ! -x "$NPM_BIN" ]; then
  apt-get install -y -q nodejs npm || true
fi
if [ "$(node_major)" -lt 20 ] || [ ! -x "$NPM_BIN" ]; then
  say "Node.js из NodeSource (в системе нет подходящего)"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -q nodejs
fi
[ "$(node_major)" -ge 20 ] && [ -x "$NPM_BIN" ] || die "не удалось поставить Node.js 20+ с npm в /usr/bin"
echo "Node.js $("$NODE_BIN" -v), npm $("$NPM_BIN" -v)"

say "Пользователь $APP_USER"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/kilin --shell /usr/sbin/nologin "$APP_USER"

say "Код в $APP_DIR (ветка $BRANCH)"
if [ ! -d "$APP_DIR/.git" ]; then
  [ -n "${GITHUB_TOKEN:-}" ] || die "репозиторий приватный — передайте GITHUB_TOKEN=... (см. deploy/README.md)"
  git clone --branch "$BRANCH" "https://x-access-token:${GITHUB_TOKEN}@${REPO}" "$APP_DIR"
  # Токен не оставляем в адресе: он хранится в файле, доступном только root.
  git -C "$APP_DIR" remote set-url origin "https://${REPO}"
  git -C "$APP_DIR" config credential.helper "store --file=/root/.kilin-git-credentials"
  printf 'https://x-access-token:%s@github.com\n' "$GITHUB_TOKEN" > /root/.kilin-git-credentials
  chmod 600 /root/.kilin-git-credentials
else
  if [ -n "${GITHUB_TOKEN:-}" ]; then
    git -C "$APP_DIR" config credential.helper "store --file=/root/.kilin-git-credentials"
    printf 'https://x-access-token:%s@github.com\n' "$GITHUB_TOKEN" > /root/.kilin-git-credentials
    chmod 600 /root/.kilin-git-credentials
  fi
  git -C "$APP_DIR" fetch origin "$BRANCH"
  git -C "$APP_DIR" checkout -q "$BRANCH"
  git -C "$APP_DIR" reset -q --hard "origin/$BRANCH"
fi
# git от root работает с каталогом, которым владеет kilin.
git config --global --add safe.directory "$APP_DIR" 2>/dev/null || true

say "Адрес сервера"
PUBLIC_IP=$(curl -4 -fsS --max-time 10 https://api.ipify.org || ip -4 route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}')
echo "Внешний IP: $PUBLIC_IP"
if getent ahostsv4 "$DOMAIN" | awk '{print $1}' | grep -qx "$PUBLIC_IP"; then
  echo "Домен $DOMAIN указывает на этот сервер"
else
  FALLBACK="${PUBLIC_IP//./-}.sslip.io"
  echo "ВНИМАНИЕ: $DOMAIN не указывает на $PUBLIC_IP."
  echo "Используем $FALLBACK — он всегда ведёт на этот IP."
  echo "Тогда в ios-app/Config/Kilin.xcconfig впишите KILIN_BASE_URL = https:/\$()/$FALLBACK"
  DOMAIN="$FALLBACK"
fi

say "Настройки .env"
ENV_FILE="$APP_DIR/.env"
rand() { "$NODE_BIN" -e "console.log(require('node:crypto').randomBytes($1).toString('hex'))"; }
if [ ! -f "$ENV_FILE" ]; then
  cat > "$ENV_FILE" <<EOF
# Настройки сервера Kilin. После правки: systemctl restart kilin-api kilin-bot
PORT=3000
APP_URL=http://127.0.0.1:3000
# Публичный адрес сервера: ссылки в ответах BotFather и в документации ботов (/docs/bots)
KILIN_PUBLIC_URL=https://$DOMAIN

# ИИ-ассистент Kilin: ключ API нейросети (без него Kilin отвечает, что не подключён)
KILIN_AI_API_KEY=${KILIN_AI_API_KEY:-}
# KILIN_AI_BASE_URL=https://185.221.214.224.sslip.io/v1
# KILIN_AI_MODEL=claude-opus-5
# KILIN_AI_PROTOCOL=openai
# Лимиты ответов на человека: KILIN_AI_HOURLY_LIMIT=60, KILIN_AI_DAILY_LIMIT=300
# Интернет для Kilin (поиск и чтение сайтов с сервера) включён; выключить: KILIN_AI_WEB=0

# Telegram-бот: жалобы модерации и сообщения от имени Kilin (необязательно)
BOT_TOKEN=${BOT_TOKEN:-}
BOT_ADMIN_ID=${BOT_ADMIN_ID:-}
BOT_SECRET=$(rand 24)

# Push в iOS: ключ .p8 одной строкой, переводы строк заменить на \n
APNS_KEY=
APNS_KEY_ID=
APNS_TEAM_ID=
APNS_BUNDLE_ID=app.kilin.messenger

# TURN/STUN для звонков — свой coturn на этом сервере (deploy/turn-setup.sh).
# TURN_SECRET — общий с coturn секрет: у каждого человека свой временный логин.
TURN_URLS=turn:$PUBLIC_IP:3478?transport=udp,turn:$PUBLIC_IP:3478?transport=tcp
TURN_SECRET=$(rand 32)
# TURN_FORCE_RELAY=1 — звук только через сервер, без прямого соединения
EOF
  echo "Создан $ENV_FILE — впишите в него ключи APNs и бота"
fi
chmod 600 "$ENV_FILE"
envget() { grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- || true; }
# Ключи, переданные в окружении, записываются в .env поверх старых.
for key in APNS_KEY APNS_KEY_ID APNS_TEAM_ID APNS_BUNDLE_ID BOT_TOKEN BOT_ADMIN_ID \
           KILIN_AI_API_KEY KILIN_AI_BASE_URL KILIN_AI_MODEL KILIN_AI_PROTOCOL \
           METERED_TURN_DOMAIN METERED_TURN_API_KEY CLOUDFLARE_TURN_KEY_ID CLOUDFLARE_TURN_API_TOKEN; do
  [ -n "${!key:-}" ] || continue
  KEY="$key" ENV_FILE="$ENV_FILE" "$NODE_BIN" -e '
    const fs = require("node:fs");
    const { KEY, ENV_FILE } = process.env;
    // Переводы строк (ключ .p8) — в \n: .env построчный.
    const value = process.env[KEY].trim().replace(/\r?\n/g, "\\n");
    const lines = fs.readFileSync(ENV_FILE, "utf8").split("\n").filter((l) => !l.startsWith(KEY + "="));
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    lines.push(`${KEY}=${value}`);
    fs.writeFileSync(ENV_FILE, lines.join("\n") + "\n");
  '
  echo "  $key записан в .env"
done

say "TURN (coturn)"
# До перезапуска API: скрипт может дописать в .env TURN_SECRET.
APP_DIR="$APP_DIR" DOMAIN="$DOMAIN" PUBLIC_IP="$PUBLIC_IP" bash "$APP_DIR/deploy/turn-setup.sh"

say "Сборка"
mkdir -p "$APP_DIR/.data"
chown -R "$APP_USER:$APP_USER" "$APP_DIR"
chmod 700 "$APP_DIR/.data"
sudo -u "$APP_USER" -H env PATH=/usr/bin:/bin NEXT_TELEMETRY_DISABLED=1 \
  bash -c "cd '$APP_DIR' && npm ci --no-audit --no-fund && npm run build"

if [ -n "${UPSTASH_REDIS_REST_URL:-}" ] && [ -n "${UPSTASH_REDIS_REST_TOKEN:-}" ]; then
  if [ -f "$APP_DIR/.data/db.json" ] || [ -f "$APP_DIR/.data/kilin.db" ]; then
    echo "База на сервере уже есть — перенос из Upstash пропущен (чтобы не затереть новые данные)"
  else
    say "Перенос базы из Upstash"
    systemctl stop kilin-api 2>/dev/null || true
    sudo -u "$APP_USER" -H env UPSTASH_REDIS_REST_URL="$UPSTASH_REDIS_REST_URL" UPSTASH_REDIS_REST_TOKEN="$UPSTASH_REDIS_REST_TOKEN" \
      bash -c "cd '$APP_DIR' && $NODE_BIN deploy/import-upstash.mjs"
  fi
fi

say "Службы systemd"
cat > /etc/systemd/system/kilin-api.service <<EOF
[Unit]
Description=Kilin API (Next.js)
After=network-online.target
Wants=network-online.target

[Service]
User=$APP_USER
WorkingDirectory=$APP_DIR
Environment=NODE_ENV=production
Environment=NEXT_TELEMETRY_DISABLED=1
# .env Next.js читает сам.
ExecStart=$NODE_BIN $APP_DIR/node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3000
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/kilin-bot.service <<EOF
[Unit]
Description=Kilin support bot (Telegram)
After=kilin-api.service
Wants=kilin-api.service

[Service]
User=$APP_USER
WorkingDirectory=$APP_DIR
ExecStart=$NODE_BIN --env-file=$APP_DIR/.env $APP_DIR/bot/bot.mjs
Restart=on-failure
RestartSec=10
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

install -m 755 "$APP_DIR/deploy/backup.sh" /usr/local/bin/kilin-backup
cat > /etc/systemd/system/kilin-backup.service <<EOF
[Unit]
Description=Kilin database backup

[Service]
Type=oneshot
Environment=APP_DIR=$APP_DIR BACKUP_DIR=$BACKUP_DIR
ExecStart=/usr/local/bin/kilin-backup
EOF
cat > /etc/systemd/system/kilin-backup.timer <<EOF
[Unit]
Description=Daily Kilin database backup

[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now kilin-api
systemctl restart kilin-api
systemctl enable --now kilin-backup.timer
if [ -n "$(envget BOT_TOKEN)" ] && [ -n "$(envget BOT_ADMIN_ID)" ]; then
  systemctl enable kilin-bot
  systemctl restart kilin-bot
else
  systemctl disable --now kilin-bot 2>/dev/null || true
  echo "Бот поддержки не запущен: в .env нет BOT_TOKEN / BOT_ADMIN_ID"
fi


say "HTTPS (Caddy) для $DOMAIN"
cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
	encode gzip
	reverse_proxy 127.0.0.1:3000
}
EOF
systemctl enable caddy
systemctl reload caddy || systemctl restart caddy

if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  say "Брандмауэр ufw"
  ufw allow 80/tcp; ufw allow 443/tcp; ufw allow 443/udp
  ufw allow 3478/tcp; ufw allow 3478/udp; ufw allow 49160:49999/udp
fi
echo
echo "Звонки: в облаке (AWS Security Group и т. п.) должны быть открыты"
echo "  UDP 3478, TCP 3478 и UDP 49160–49999 — иначе через мобильную сеть звонки не соединятся."

say "Проверка"
for _ in $(seq 1 30); do
  curl -fsS http://127.0.0.1:3000/api/health >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS http://127.0.0.1:3000/api/health && echo "  ← API отвечает локально"
sleep 3
if curl -fsS --max-time 30 "https://$DOMAIN/api/health" >/dev/null; then
  echo "Готово: https://$DOMAIN работает"
else
  echo "HTTPS пока не отвечает — Caddy получает сертификат, проверьте через минуту:"
  echo "  curl https://$DOMAIN/api/health ; journalctl -u caddy -n 50"
fi
echo
echo "Адрес для iOS-приложения: https://$DOMAIN"
echo "Логи: journalctl -u kilin-api -f     Обновление: bash $APP_DIR/deploy/update.sh"
