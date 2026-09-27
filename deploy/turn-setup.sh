#!/usr/bin/env bash
# Настройка coturn — своего TURN/STUN для звонков — по /opt/kilin/.env.
# Вызывается из install.sh и update.sh; повторный запуск безопасен:
# coturn перезапускается, только если настройки правда поменялись
# (перезапуск обрывает звонки, которые сейчас идут через ретранслятор).
#
#   bash /opt/kilin/deploy/turn-setup.sh
#
# Что делает:
#   - добавляет в .env общий секрет TURN_SECRET (временные логины на
#     каждого человека вместо одного общего пароля) и адреса TURN_URLS,
#     если их нет;
#   - пишет /etc/turnserver.conf: внешний и внутренний адрес сервера
#     (на AWS и других облаках сервер за NAT), разрешает ретрансляцию
#     между двумя клиентами, которые оба пришли через этот TURN.
#
# Переменные (необязательные): APP_DIR, DOMAIN, PUBLIC_IP.

set -euo pipefail
APP_DIR="${APP_DIR:-/opt/kilin}"
ENV_FILE="$APP_DIR/.env"
CONF=/etc/turnserver.conf

[ "$(id -u)" = 0 ] || { echo "запустите от root" >&2; exit 1; }
[ -f "$ENV_FILE" ] || { echo "нет $ENV_FILE — сначала deploy/install.sh" >&2; exit 1; }
command -v turnserver >/dev/null || { echo "coturn не установлен: apt-get install -y coturn" >&2; exit 1; }

envget() { grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- || true; }
envset() {
  # Дописать или заменить строку KEY=value.
  if grep -qE "^$1=" "$ENV_FILE"; then
    sed -i "s|^$1=.*|$1=$2|" "$ENV_FILE"
  else
    printf '%s=%s\n' "$1" "$2" >> "$ENV_FILE"
  fi
}

PRIVATE_IP=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for(i=1;i<=NF;i++) if($i=="src") {print $(i+1); exit}}')
PUBLIC_IP="${PUBLIC_IP:-$(curl -4 -fsS --max-time 10 https://api.ipify.org 2>/dev/null || true)}"
PUBLIC_IP="${PUBLIC_IP:-$PRIVATE_IP}"
[ -n "$PUBLIC_IP" ] || { echo "не удалось узнать адрес сервера" >&2; exit 1; }
DOMAIN="${DOMAIN:-$(awk 'NF && $1 !~ /^#/ {print $1; exit}' /etc/caddy/Caddyfile 2>/dev/null || true)}"
DOMAIN="${DOMAIN:-kilin}"

# Секрет и адреса — в .env (их читает API и выдаёт приложению).
if [ -z "$(envget TURN_SECRET)" ]; then
  envset TURN_SECRET "$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  echo "  TURN_SECRET добавлен в .env"
fi
if [ -z "$(envget TURN_URLS)" ]; then
  envset TURN_URLS "turn:$PUBLIC_IP:3478?transport=udp,turn:$PUBLIC_IP:3478?transport=tcp"
  echo "  TURN_URLS добавлен в .env"
fi
chmod 600 "$ENV_FILE"
SECRET=$(envget TURN_SECRET)

# Сервер за NAT (AWS, Yandex Cloud и т. п.): coturn слушает внутренний
# адрес, а клиентам сообщает внешний.
if [ -n "$PRIVATE_IP" ] && [ "$PRIVATE_IP" != "$PUBLIC_IP" ]; then
  EXTERNAL="$PUBLIC_IP/$PRIVATE_IP"
else
  EXTERNAL="$PUBLIC_IP"
fi

NEW_CONF=$(mktemp)
trap 'rm -f "$NEW_CONF"' EXIT
{
  echo "# Создано deploy/turn-setup.sh — правки вручную перезапишутся."
  echo "listening-port=3478"
  echo "external-ip=$EXTERNAL"
  echo "realm=$DOMAIN"
  echo "fingerprint"
  # Временные логины: «срок:пользователь», пароль — HMAC от секрета
  # (src/lib/turn.ts). Общего постоянного пароля больше нет.
  echo "use-auth-secret"
  echo "static-auth-secret=$SECRET"
  echo "stale-nonce=600"
  echo "min-port=49160"
  echo "max-port=49999"
  echo "no-tls"
  echo "no-dtls"
  echo "no-cli"
  echo "no-multicast-peers"
  echo "no-software-attribute"
  echo "# Не пускать ретрансляцию во внутренние сети сервера…"
  for range in 0.0.0.0-0.255.255.255 10.0.0.0-10.255.255.255 100.64.0.0-100.127.255.255 \
               127.0.0.0-127.255.255.255 169.254.0.0-169.254.255.255 172.16.0.0-172.31.255.255 \
               192.168.0.0-192.168.255.255; do
    echo "denied-peer-ip=$range"
  done
  echo "# …кроме адресов самого сервера: когда оба собеседника за строгим NAT"
  echo "# (два телефона в мобильной сети), звук идёт ретранслятор → ретранслятор,"
  echo "# и без этого coturn отбрасывал бы его как «внутренний адрес»."
  echo "allowed-peer-ip=$PUBLIC_IP"
  if [ -n "$PRIVATE_IP" ] && [ "$PRIVATE_IP" != "$PUBLIC_IP" ]; then
    echo "allowed-peer-ip=$PRIVATE_IP"
  fi
} > "$NEW_CONF"

[ -f /etc/default/coturn ] && sed -i 's/^#\?TURNSERVER_ENABLED=.*/TURNSERVER_ENABLED=1/' /etc/default/coturn
systemctl enable --quiet coturn

if [ -f "$CONF" ] && cmp -s "$NEW_CONF" "$CONF" && systemctl is-active --quiet coturn; then
  echo "  coturn: настройки не менялись"
else
  # В файле секрет: читать его может только служба coturn (пользователь turnserver).
  TURN_GROUP=$(id -gn turnserver 2>/dev/null || true)
  if [ -n "$TURN_GROUP" ]; then
    install -m 640 -o root -g "$TURN_GROUP" "$NEW_CONF" "$CONF"
  else
    install -m 644 "$NEW_CONF" "$CONF"
  fi
  systemctl restart coturn
  echo "  coturn перезапущен: внешний адрес $EXTERNAL"
fi

if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  ufw allow 3478/tcp >/dev/null; ufw allow 3478/udp >/dev/null; ufw allow 49160:49999/udp >/dev/null
fi
