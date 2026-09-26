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

## 1. Установка (один раз, ~5 минут)

1. На GitHub создайте токен только для чтения: Settings → Developer
   settings → Fine-grained tokens → Generate new token → Repository
   access: *Only select repositories* → `Kilin-Messenger` → Permissions →
   **Contents: Read-only**.
2. Зайдите на сервер: `ssh root@13.143.134.118`.
3. Выполните (подставьте токен):
   ```bash
   curl -fsSL -H "Authorization: Bearer ТОКЕН" \
     https://raw.githubusercontent.com/antriclnco-coder/Kilin-Messenger/main/deploy/install.sh \
     | GITHUB_TOKEN=ТОКЕН bash
   ```
4. В конце скрипт напишет адрес для приложения, например
   `https://srv-43138.msk.sh`, и проверит, что он отвечает.

Если домен `srv-43138.msk.sh` не указывает на сервер, скрипт сам возьмёт
`13-143-134-118.sslip.io` и скажет об этом — тогда этот адрес надо
вписать в `ios-app/Config/Kilin.xcconfig`.

## 2. Перенос секретов с Vercel

Vercel → проект → Settings → Environment Variables. Скопируйте значения
в `/opt/kilin/.env` (`nano /opt/kilin/.env`):

- `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID` — push в iOS;
  `APNS_KEY` одной строкой, переводы строк заменить на `\n`;
- `BOT_TOKEN`, `BOT_ADMIN_ID` — бот поддержки;
- `METERED_*` или `CLOUDFLARE_TURN_*` — если были; иначе звонки пойдут
  через свой coturn (`TURN_*` уже заполнены скриптом).

**Не переносите** `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` и
`VAPID_*`: база теперь в файле, Web Push больше нет.

Затем: `bash /opt/kilin/deploy/install.sh` (подхватит бота) или просто
`systemctl restart kilin-api kilin-bot`.

## 3. Перенос базы из Upstash

Все пользователи, пароли, чаты, сообщения и сессии переезжают как есть —
приложение на телефонах останется в аккаунте.

```bash
cd /opt/kilin
systemctl stop kilin-api
UPSTASH_REDIS_REST_URL=https://... UPSTASH_REDIS_REST_TOKEN=... \
  sudo -u kilin -E node deploy/import-upstash.mjs
systemctl start kilin-api
```

Делайте это последним шагом: что успеют написать на старом сервере после
переноса, на новый не попадёт. После проверки проект на Vercel можно
удалить.

## 4. iOS-приложение

Адрес уже прописан в `ios-app/Config/Kilin.xcconfig`
(`https://srv-43138.msk.sh`). Кто раньше вручную вводил адрес
`*.vercel.app` на экране «Сервер», автоматически переедет на новый.
Соберите и выложите новую сборку.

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
