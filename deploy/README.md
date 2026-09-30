# Сервер Kilin: установка и переезд с Vercel

API живёт на своём сервере (сейчас `13-143-134-118.sslip.io`, 13.143.134.118,
Ubuntu 26.04). Веб-версии больше нет — только API для iOS-приложения.

| Что | Где |
|---|---|
| Код | `/opt/kilin` (владелец — пользователь `kilin`) |
| База | `/opt/kilin/.data/kilin.db` (SQLite; старая `db.json` переносится в неё сама при первом запуске и остаётся рядом копией `db.json.migrated-<время>`) |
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
export KILIN_AI_API_KEY='sk-...'             # ключ нейросети для ИИ-ассистента Kilin
export BOT_TOKEN='123456:AA...'               # Telegram-бот (жалобы, сообщения от Kilin)
export BOT_ADMIN_ID='123456789'
export UPSTASH_REDIS_REST_URL='https://....upstash.io'   # старая база (у Vercel может называться KV_REST_API_URL)
export UPSTASH_REDIS_REST_TOKEN='...'                     # (или KV_REST_API_TOKEN)
curl -fsSL -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github.raw+json" \
  "https://api.github.com/repos/antriclnco-coder/Kilin-Messenger/contents/deploy/install.sh?ref=main" \
  -o /tmp/install.sh && bash /tmp/install.sh
```

Скрипт поставит всё, запишет ключи в `/opt/kilin/.env`, перенесёт базу
из Upstash (только если на сервере базы ещё нет — повторный запуск её не
затрёт) и в конце покажет адрес для приложения.

Адрес `13-143-134-118.sslip.io` — бесплатный домен, который всегда ведёт
на IP сервера (домен хостинга `srv-43138.msk.sh` в DNS не прописан).
Появится свой домен — направьте его A-записью на 13.143.134.118 и
запустите установку с `DOMAIN=ваш.домен`.

Потом:
- проверьте с телефона, что всё на месте, и удалите проект на Vercel —
  что напишут на старом сервере после переноса, сюда не попадёт;
- соберите новую сборку iOS (адрес уже прописан; у кого был введён
  адрес `*.vercel.app`, приложение само переедет на новый).

Поменять ключи позже: снова выполнить команду выше с нужными `export`
или поправить `/opt/kilin/.env` и `systemctl restart kilin-api kilin-bot`.
`UPSTASH_*` и `VAPID_*` в `.env` не кладите: база теперь локальная (SQLite), Web Push нет.

## ИИ-ассистент Kilin

Чат «Kilin» (бывшая «Поддержка») отвечает нейросетью. Сервер сам ходит
к API нейросети — ключ хранится только в `/opt/kilin/.env`, в приложение
и в репозиторий он не попадает. Включить или сменить ключ:

```bash
sed -i '/^KILIN_AI_API_KEY=/d' /opt/kilin/.env
echo 'KILIN_AI_API_KEY=sk-ВАШ_КЛЮЧ' >> /opt/kilin/.env
systemctl restart kilin-api
```

Необязательные настройки там же, в `.env`:

| Переменная | По умолчанию | Что это |
|---|---|---|
| `KILIN_AI_BASE_URL` | `https://185.221.214.224.sslip.io/v1` | адрес API |
| `KILIN_AI_MODEL` | `claude-opus-5` | модель |
| `KILIN_AI_PROTOCOL` | `openai` | формат API: `openai` (`/chat/completions`) или `anthropic` (`/messages`) |
| `KILIN_AI_MAX_TOKENS` | `4096` | предел длины одного ответа |
| `KILIN_AI_HOURLY_LIMIT`, `KILIN_AI_DAILY_LIMIT` | `60`, `300` | сколько ответов в час и в сутки получает один человек |
| `KILIN_AI_WEB` | включено | `0` — Kilin без интернета (поиск и чтение сайтов идут с сервера, ключи не нужны) |
| `KILIN_AI_PRICE_IN`, `KILIN_AI_PRICE_OUT` | по модели | цена вашего прокси, $ за 1 млн токенов (вход, выход), если она не официальная — для учёта затрат |
| `KILIN_FX_RUB` | `84` | курс ₽/$ для оценки затрат в рублях |
| `KILIN_CHANNEL_MAX_SUBSCRIBERS` | `50000` | предел подписчиков одного канала |
| `KILIN_PUBLIC_URL` | `https://13-143-134-118.sslip.io` | публичный адрес сервера: ссылки в ответах BotFather и адрес в документации ботов (`/docs/bots`) |
| `KILIN_DOCS_DIR` | `<папка сервера>/docs` | где лежит `bots.md` для страницы `/docs/bots` (нужна только если служба стартует не из папки сервера) |
| `KILIN_PLANS_HIDDEN` | выключено | `1` — прятать карточку «Kilin Plus» в приложении (например, на время проверки App Store) |

Сколько стоит Kilin: каждый ответ пишется в базу (`ai_usage`), сводка за
30 дней — `node /opt/kilin/deploy/ai-usage.mjs` (можно `--days 7`): ответы,
токены, затраты в рублях, медиана и 90-й процентиль на человека, модели,
самые затратные. По этим цифрам ставится цена Kilin Plus.

Проверка: напишите Kilin в приложении. Если ключа нет или он неверный,
Kilin так и ответит под своим пузырём; подробности — `journalctl -u kilin-api -f`.
Переписка с Kilin никуда не пересылается (раньше сообщения «Поддержки»
уходили админу в Telegram). Бот `kilin-bot` по-прежнему присылает жалобы
и умеет написать человеку от имени Kilin: `/to логин текст`.

## Звонки: свой TURN (coturn)

Весь путь звонка идёт через этот сервер: сигналинг — API, адрес
устройства — STUN coturn, а если прямое соединение между телефонами
невозможно (мобильные операторы, корпоративные сети) — звук через
ретранслятор coturn. Настройку пишет `deploy/turn-setup.sh`; его вызывают
`install.sh` и `update.sh`, coturn перезапускается, только если настройки
поменялись.

- У каждого человека свой временный логин TURN на сутки (подпись
  секретом `TURN_SECRET` из `.env`, схема TURN REST API) — общего пароля,
  который можно вытащить из приложения, больше нет.
- Сервер за NAT облака (AWS и т. п.): coturn знает и внешний, и
  внутренний адрес и пропускает звук «ретранслятор → ретранслятор», когда
  оба собеседника за строгим NAT.
- **В панели облака (AWS → Security Group) должны быть открыты входящие
  UDP 3478, TCP 3478 и UDP 49160–49999.** `ufw` на сервере скрипт открывает
  сам, а облачный брандмауэр — нет. Без этого звонки через мобильную сеть
  не соединяются.
- `TURN_FORCE_RELAY=1` в `.env` — звук только через сервер, без прямого
  соединения телефонов (адреса собеседников скрыты друг от друга, но чуть
  больше задержка и трафик сервера). После правки — `systemctl restart kilin-api`.

Проверка: `systemctl status coturn`, `journalctl -u coturn -n 50`;
в логе при звонке через мобильную сеть видны `ALLOCATE` и `session … closed`.

## Повседневное

```bash
bash /opt/kilin/deploy/update.sh      # обновить до свежего main
journalctl -u kilin-api -f            # логи API
systemctl status kilin-api kilin-bot caddy coturn
kilin-backup                          # копия базы прямо сейчас
```

Восстановить базу из копии (`kilin-ДАТА.db.gz`):
```bash
systemctl stop kilin-api
rm -f /opt/kilin/.data/kilin.db-wal /opt/kilin/.data/kilin.db-shm
gunzip -c /var/backups/kilin/kilin-ДАТА.db.gz > /opt/kilin/.data/kilin.db
chown kilin:kilin /opt/kilin/.data/kilin.db
systemctl start kilin-api
```

Копии снимаются средствами SQLite (`deploy/db-backup.mjs`), служба при
этом работает. Посмотреть базу руками — только копию, не рабочий файл:
`sqlite3 kilin-ДАТА.db` (пакет `sqlite3`).

### Переход с db.json на SQLite

Происходит сам при первом `update.sh` после этого изменения: перед
обновлением `kilin-backup` сохраняет `db.json` в копии, служба при запуске
видит пустую `kilin.db` и рядом `db.json` — переносит всё (пользователи,
сессии — приложение останется в аккаунте, чаты, сообщения, файлы, отметки
прочтения, папки) одной транзакцией и переименовывает файл в
`db.json.migrated-<время>`. В журнале: `journalctl -u kilin-api | grep "\[db\]"`.
Если перенос упал, `db.json` остаётся на месте, и следующий запуск
попробует снова. Откат на старую версию: `git checkout` прежнего коммита,
`mv .data/db.json.migrated-* .data/db.json`, `rm .data/kilin.db*`.

## Безопасность

- Пароль root, выданный хостингом, смените сразу: `passwd`. Лучше войти
  по SSH-ключу и выключить вход по паролю (`PasswordAuthentication no`
  в `/etc/ssh/sshd_config`).
- API слушает только 127.0.0.1; наружу открыты 80/443 (Caddy),
  3478 и 49160–49999/udp (TURN).

## Модерация каналов

Жалобы на каналы приходят админу в телеграм (`Канал: название (@имя)`).
Заблокировать канал (он исчезает из поиска и списков, посты не отдаются) или
вернуть его: `node /opt/kilin/deploy/channel-ban.mjs @имя причина…`,
`… @имя --unban`, `… --list`.
