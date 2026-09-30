@AGENTS.md

## Git: изменения — сразу в main

Владелец репозитория так распорядился: каждое законченное изменение
Claude сам доводит до `main`, не спрашивая отдельно.

1. Коммит в рабочую ветку сессии, `git push`.
2. Pull request в `main` (если открытого для этой ветки нет) с понятным
   описанием на русском.
3. Сразу влить его (merge) и сообщить ссылку.
4. Если ветка уже влита — следующую правку делать от свежего `main`
   новым pull request, не в старый.

Не вливать, если: изменение незакончено, есть конфликт, который меняет
чужую логику, или CI красный — тогда написать, что мешает.

## Проект: iOS-приложение + сервер API

Веб-версии нет: в корне только сервер API (Next.js, `src/app/api/*`) для
iOS-клиента из `ios-app/` (свои правила — `ios-app/CLAUDE.md`). Сервер
работает на своём сервере `13-143-134-118.sslip.io`; установка и обновление —
`deploy/README.md`. Указание из `AGENTS.md` про документацию Next.js
относится к серверному коду (`src/`, конфиги Next.js), для `ios-app/` и
`bot/` оно не нужно.

## Карта сервера

| Где | Что |
|---|---|
| `src/app/api/*/route.ts` | тонкие маршруты: разбор тела, вход (`getUserFromRequest`), вызов lib, JSON |
| `src/lib/db.ts`, `db-schema.ts`, `rows.ts` | SQLite `.data/kilin.db` (better-sqlite3): всё, что меняет базу, — внутри `write()` (синхронно, без `await`); схема — миграции в `db-schema.ts` (только дописывать в конец); общие запросы — `rows.ts`; старая `db.json` переносится сама (`db-import.ts`) |
| `src/lib/chat-store.ts` | чаты, сообщения, вложения (`validateAttachment`), пересылка, чат с Kilin (`ensureAssistantChat`). Лента `getChatMessages(..., {compact})`: `compact=1` — без `senderAvatar` (фото до 300 КБ повторялось в каждом сообщении); любой новый «тяжёлый» элемент ответа ленты — только за такой флаг |
| `src/lib/assistant*.ts` | ИИ-ассистент Kilin (логин `support`, `SUPPORT_USER_ID`), поток ответа, лимиты, инструменты `web_search`/`open_url` |
| `src/lib/plans.ts`, `ai-usage.ts` | тарифы Kilin Plus (`GET/POST /api/plan`; каталог отдаёт сервер, покупка пока закрыта — у всех `free`, ограничений по тарифу нет) и учёт затрат на нейросеть: `assistant.ts` пишет каждый ответ в `ai_usage` (токены из ответа API или оценка), `deploy/ai-usage.mjs` — сводка в рублях |
| `src/lib/web-tools.ts` | «браузер» Kilin без ключей: поиск (DuckDuckGo → Bing → Mojeek → Википедия) и чтение страниц; внутренние адреса закрыты (свой DNS-lookup), `KILIN_AI_WEB=0` — выключить |
| `src/lib/channels.ts` | каналы (`chats.kind = 'channel'`, id `chn:…`): роли owner/admin/subscriber и права админа (битовая маска `CHANNEL_RIGHT`; `hasRight`/`requireRight` — проверять для любого действия админа), публичные `@имена` и поиск, чёрный список, уникальные просмотры (`message_views`), лимиты. Каналы отдаются только с `?channels=1` (старые сборки не знают вид `channel`); `memberChat()` скрывает заблокированные админом каналы (`deploy/channel-ban.mjs`) |
| `src/lib/group-extras.ts` | группы: кто может добавлять (`groupInvites`, блокировка), ссылки-приглашения (`/join/<код>`), «кто прочитал», упоминания `@логин`, поиск по всем чатам |
| `src/lib/system-notices.ts` | «Системные уведомления» (`sys:<userId>`): вход в аккаунт, завершённые сеансы; только чтение |
| `src/lib/i18n.ts` | язык интерфейса из `Accept-Language` (`langOf(request)`; нет заголовка — русский) и подстановки `fill`. Сервер переводит только то, что пишет сам: «Системные уведомления» (`TEXTS` в `system-notices.ts`), ответы Kilin про лимиты, язык ответов нейросети. Русские тексты ошибок переводит приложение по своему каталогу — новая ошибка требует строки в `ios-app/Shared/Localizable.xcstrings`. BotFather, `docs/bots.md` и Bot API — только по-русски |
| `src/lib/privacy.ts` | приватность: кто видит «в сети» (`presenceFor` — через него отдавать `online`/`lastSeenAt` чужих), кто может звонить (`canCall`), самоудаление неактивных (`inactiveAccounts`, раз в час из `instrumentation.ts`) |
| `src/lib/moderation.ts` | блокировки (`blockReason`) и жалобы — проверять для всего, что доставляется в личку |
| `src/lib/bots.ts`, `bot-updates.ts`, `bot-api.ts`, `bot-webhook.ts`, `botfather.ts` | боты: бот — `users.is_bot = 1` + строка `bots` (токен `<число>:<секрет>`, в базе SHA-256 секрета; войти от его имени нельзя). `bot-updates.ts` — очередь событий (`bot_updates`) и правила «что получает бот» (личка — всё, группа — команды/упоминания/ответы при приватности); работает только на SQL, потому что `insertMessage` в `rows.ts` вызывает его для каждого нового сообщения. `bot-api.ts` — методы Bot API (`/bot<токен>/<метод>`, маршрут `src/app/bot/[token]/[method]`, адрес «как у Telegram» — rewrites в `next.config.ts`) и нажатие кнопок (`pressButton`, `POST …/messages/:mid/callback`). `botfather.ts` — служебный бот `botfather` (диалоги `/newbot`, `/mybots`… по шагам в `bot_dialogs`), отвечает через `sendAsBot`. Страница руководства — `GET /docs/bots` из `docs/bots.md`. Контракт для разработчиков ботов — `docs/bots.md`, для приложения — раздел «Боты» в `docs/api.md` |
| `src/lib/call-store.ts`, `turn.ts` | звонки (только личный чат двух людей) и TURN |
| `src/lib/push.ts`, `apns.ts` | токены устройств и отправка APNs |
| `src/instrumentation.ts` | фоновая доставка отложенных, самоудаление неактивных аккаунтов |
| `scripts/smoke-api.mjs` | живой смоук-тест API (только localhost) |

Контракт API для приложения — `docs/api.md`: меняется маршрут → меняется
справочник, Swift-модели в `ios-app/Shared/` и смоук-тест в одном изменении
(порядок — скилл `kilin-api-change`). Сервер обратно совместим со старыми
сборками приложения. `docs/ios-claude-code-prompt.md` и
`docs/ios-migration-plan.md` — исторические, как контракт не использовать.
Последний аудит и список известных проблем — `docs/audit-2026-09.md`.

## Проверки и скиллы проекта

| Когда | Что |
|---|---|
| правка `src/`, `scripts/`, `package*.json` | `bash .claude/skills/kilin-server-check/scripts/check.sh` (lint, типы, сборка, смоук-тест; `--quick` — без сборки и смоука) |
| правка `ios-app/**/*.swift` | `node .claude/skills/swift-syntax-check/scripts/check.mjs` (Xcode в облаке нет — только синтаксис) |
| новый/изменённый маршрут | скилл `kilin-api-change` |
| выкладка в `main` | скилл `kilin-ship` |
| вопросы про рабочий сервер, логи, `.env` | скилл `kilin-server-ops` (SSH из сессии нет) |

Те же проверки идут в GitHub Actions (`.github/workflows/checks.yml`) на
каждый pull request: перед влитием дождаться зелёного результата.
iOS-скиллы — `ios-app/CLAUDE.md` и `docs/ios-skills.md`.
