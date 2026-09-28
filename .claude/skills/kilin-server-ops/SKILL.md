---
name: kilin-server-ops
description: Эксплуатация рабочего сервера Kilin (13-143-134-118.sslip.io) — обновление до свежего main, логи, диагностика «не приходят push», «Kilin не отвечает», «звонки не соединяются», «приложение не видит сервер», копии и восстановление базы, смена ключей в .env. Использовать, когда пользователь спрашивает про сервер, деплой, выкладку, падение или настройки окружения.
---

# Сервер Kilin: выкладка и диагностика

Из облачной сессии Claude **нет доступа к серверу** (SSH нет). Команды
ниже выполняет владелец в `ssh root@13.143.134.118`; ваша задача — дать
точную команду, объяснить, что она сделает, и разобрать вывод, который он
пришлёт. Полное описание установки — `deploy/README.md`.

| Что | Где |
|---|---|
| Код, сборка | `/opt/kilin` (пользователь `kilin`) |
| База | `/opt/kilin/.data/kilin.db` (SQLite, файлы вложений — внутри, в таблице `media`; журнал `kilin.db-wal`) |
| Секреты | `/opt/kilin/.env` (права 600) |
| Копии базы | `/var/backups/kilin`, каждый день в 03:30, 14 последних |
| Службы | `kilin-api` (Next.js, 127.0.0.1:3000), `kilin-bot`, `caddy` (HTTPS), `coturn` (TURN) |

## Выкладка после влития в main

```bash
bash /opt/kilin/deploy/update.sh
```

Делает копию базы → `git reset --hard origin/main` → `npm ci` →
`npm run build` → перезапуск `kilin-api` (и бота) → ждёт `/api/health`.
Во время сборки API может ~1 мин не отвечать (сборка идёт на месте).
Сообщение `Обновлено: <коммит>` — успех; иначе — `journalctl -u kilin-api -n 100`.

Выкладывать нужно только изменения сервера (`src/`, `bot/`, `deploy/`,
`package*.json`). Правки `ios-app/` и документации сервер не трогают.

## Диагностика

Начинать всегда с:

```bash
curl -fsS https://13-143-134-118.sslip.io/api/health     # снаружи
systemctl status kilin-api kilin-bot caddy coturn --no-pager
journalctl -u kilin-api -n 100 --no-pager
```

| Симптом | Где смотреть |
|---|---|
| Приложение: «Нет соединения с сервером» | `health` снаружи; `journalctl -u caddy -n 50` (сертификат); `ufw status` (80/443) |
| Не приходят push | в `.env` заданы `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID`? Сборка из Xcode — sandbox, TestFlight/App Store — production: токены разных сред не смешиваются. Сервер сам удаляет «мёртвые» токены |
| Kilin отвечает «не подключён к нейросети» | нет `KILIN_AI_API_KEY` в `.env` → вписать и `systemctl restart kilin-api` |
| Kilin: «отклонила ключ» / «перегружена» / «не найдены» | ключ, лимиты или `KILIN_AI_BASE_URL`/`KILIN_AI_MODEL` провайдера |
| Kilin: «Слишком много вопросов подряд» | лимиты `KILIN_AI_HOURLY_LIMIT` / `KILIN_AI_DAILY_LIMIT` (60/300 на человека) |
| «Сколько стоит Kilin», «во сколько человек обходится» | `node /opt/kilin/deploy/ai-usage.mjs [--days N]` — затраты на нейросеть по таблице `ai_usage` (оценка по прайсу, рубли по `KILIN_FX_RUB`) |
| Звонок не соединяется через мобильную сеть | `systemctl status coturn`; UDP 3478 и 49160–49999 открыты; `TURN_*` в `.env` совпадают с `/etc/turnserver.conf` |
| Бот молчит | `journalctl -u kilin-bot -n 50`; `BOT_TOKEN`, `BOT_ADMIN_ID`, `BOT_SECRET` в `.env` |
| Отложенные не уходят | фоновая доставка — `src/instrumentation.ts` раз в 15 с; смотреть ошибки в логе API |
| Диск заполнен | `du -sh /opt/kilin/.data /var/backups/kilin`; база растёт с медиа; старые `db.json.migrated-*` после проверки переноса можно убрать |
| После обновления «База новее кода» в логе | откатили код на версию до новой миграции схемы — вернуть свежий `main` |

## База

Копия прямо сейчас: `kilin-backup`. Восстановление:

```bash
systemctl stop kilin-api
rm -f /opt/kilin/.data/kilin.db-wal /opt/kilin/.data/kilin.db-shm
gunzip -c /var/backups/kilin/kilin-ДАТА.db.gz > /opt/kilin/.data/kilin.db
chown kilin:kilin /opt/kilin/.data/kilin.db
systemctl start kilin-api
```

Копия снимается средствами SQLite (`deploy/db-backup.mjs`) без остановки
службы; `cp kilin.db` на ходу — нельзя (журнал WAL, копия может быть битой).
Посмотреть данные — на копии: `sqlite3 /tmp/копия.db` (пакет `sqlite3`).
Ручные правки рабочей базы — только при остановленной `kilin-api` и после
`kilin-backup`.

Переход со старой `db.json` — сам при первом запуске новой версии: перенос
одной транзакцией, файл остаётся копией `db.json.migrated-<время>`; итог —
`journalctl -u kilin-api | grep "\[db\]"`. Старые копии `db-*.json.gz` в
`/var/backups/kilin` — это база до переноса.

## Ключи и настройки

`.env` правится на сервере, после — `systemctl restart kilin-api kilin-bot`.
Переменные и значения по умолчанию — `deploy/README.md` и шапка
`deploy/install.sh`. Секреты в репозиторий и в чат не копировать; просить
пользователя вписать их самому.

## Чего не делать

- Не предлагать `git pull` в `/opt/kilin` руками вместо `update.sh`
  (права, сборка, перезапуск).
- Не советовать `rm -rf /opt/kilin/.data` и прочие необратимые команды
  без явной копии базы и подтверждения владельца.
- Не открывать порт 3000 наружу: API слушает 127.0.0.1, снаружи — только Caddy.
