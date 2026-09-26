# Сервер Kilin: установка и переезд с Vercel

API живёт на своём сервере (сейчас `srv-43138.msk.sh`, 13.143.134.118,
Ubuntu 26.04). Веб-версии больше нет — только API для iOS-приложения.

| Что | Где |
|---|---|
| Код | `/opt/kilin` (владелец — пользователь `kilin`) |
| База | `/opt/kilin/.data/db.json` |
| Настройки и секреты | `/opt/kilin/.env` (права 600) |
| Копии базы | `/var/backups/kilin`, каждый день в 03:30, 14 последних |
| Службы | `kilin-api` (Next.js, 127.0.0.1:3000), `kilin-bot`, `caddy` (HTTPS), `coturn` (TURN для звонков) |

## Установка одной командой

Зайдите на сервер (`ssh root@13.143.134.118`), подставьте свои значения
и вставьте всё целиком. Ненужные строки можно удалить — например, без
APNs сервер работает, только без push.

```bash
export GITHUB_TOKEN='github_pat_...'          # GitHub → Settings → Developer settings → Fine-grained tokens, Contents: Read-only на Kilin-Messenger
export APNS_KEY_ID='ABC123DEFG'               # Vercel → Settings → Environment Variables
export APNS_TEAM_ID='XYZ987TEAM'
export APNS_BUNDLE_ID='app.kilin.messenger'
export APNS_KEY='-----BEGIN PRIVATE KEY-----
...содержимое .p8 как есть, можно в несколько строк...
-----END PRIVATE KEY-----'
export BOT_TOKEN='123456:AA...'               # бот поддержки
export BOT_ADMIN_ID='123456789'
export UPSTASH_REDIS_REST_URL='https://....upstash.io'   # старая база (у Vercel может называться KV_REST_API_URL)
export UPSTASH_REDIS_REST_TOKEN='...'                     # (или KV_REST_API_TOKEN)
curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" \
  https://raw.githubusercontent.com/antriclnco-coder/Kilin-Messenger/main/deploy/install.sh | bash
```

Скрипт поставит всё, запишет ключи в `/opt/kilin/.env`, перенесёт базу
из Upstash (только если на сервере базы ещё нет — повторный запуск её не
затрёт) и в конце покажет адрес для приложения.

Если домен `srv-43138.msk.sh` не указывает на сервер, скрипт возьмёт
`13-143-134-118.sslip.io` и скажет об этом — тогда этот адрес надо
вписать в `ios-app/Config/Kilin.xcconfig`.

Потом:
- проверьте с телефона, что всё на месте, и удалите проект на Vercel —
  что напишут на старом сервере после переноса, сюда не попадёт;
- соберите новую сборку iOS (адрес уже прописан; у кого был введён
  адрес `*.vercel.app`, приложение само переедет на новый).

Поменять ключи позже: снова выполнить команду выше с нужными `export`
или поправить `/opt/kilin/.env` и `systemctl restart kilin-api kilin-bot`.
`UPSTASH_*` и `VAPID_*` в `.env` не кладите: база теперь в файле, Web Push нет.

## Повседневное

```bash
bash /opt/kilin/deploy/update.sh      # обновить до свежего main
journalctl -u kilin-api -f            # логи API
systemctl status kilin-api kilin-bot caddy coturn
kilin-backup                          # копия базы прямо сейчас
```

Восстановить базу из копии:
```bash
systemctl stop kilin-api
gunzip -c /var/backups/kilin/db-ДАТА.json.gz > /opt/kilin/.data/db.json
chown kilin:kilin /opt/kilin/.data/db.json
systemctl start kilin-api
```

## Безопасность

- Пароль root, выданный хостингом, смените сразу: `passwd`. Лучше войти
  по SSH-ключу и выключить вход по паролю (`PasswordAuthentication no`
  в `/etc/ssh/sshd_config`).
- API слушает только 127.0.0.1; наружу открыты 80/443 (Caddy),
  3478 и 49160–49999/udp (TURN).
