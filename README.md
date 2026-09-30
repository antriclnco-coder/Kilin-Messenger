# Kilin Messenger (beta)

Мессенджер для iOS: личные чаты и группы, фото, видео, голосовые, реакции,
ответы и пересылка, аудиозвонки (WebRTC + CallKit), push через APNs.

- `ios-app/` — приложение (Swift, SwiftUI, Liquid Glass). Открывается в
  Xcode: `ios-app/Kilin.xcodeproj`, инструкция — `ios-app/README.md`.
- Корень репозитория — сервер API на Next.js 16 (только маршруты
  `src/app/api/*`, веб-интерфейса нет). Работает на своём сервере
  `https://13-143-134-118.sslip.io`; установка и обновление — `deploy/README.md`.

## Команды

```bash
npm run dev     # сервер API локально, http://localhost:3000
npm run build   # сборка
npm run lint    # ESLint
npm run typecheck  # TypeScript
npm run smoke   # смоук-тест API против запущенного локального сервера

bash .claude/skills/kilin-server-check/scripts/check.sh  # всё сразу на временном сервере
```

Смоук-тест (`scripts/smoke-api.mjs`) регистрирует временных пользователей,
проверяет вход, чаты, доступ, блокировки, вложения, звонки и push-токены и
удаляет пользователей за собой; по умолчанию работает только с localhost.
Тесты iOS — `ios-app/KilinTests`. Те же проверки сервера и синтаксиса Swift
идут в GitHub Actions на каждый pull request (`.github/workflows/checks.yml`).

## Где что лежит

- `src/app/api/*` — API: вход, чаты, сообщения, звонки, push, бот.
  Авторизация — заголовок `Authorization: Bearer <session>` из ответа входа.
  Справочник по всем маршрутам — `docs/api.md`.
- `src/app/api/health` — проверка, что сервер жив.
- `src/app/profile/[username]` — ссылка на профиль: открывает приложение
  (`kilin://profile/<username>`).
- `src/lib/db.ts` — хранилище: локальная SQLite `.data/kilin.db` (на
  сервере — `/opt/kilin/.data`), драйвер better-sqlite3. Схема и миграции —
  `db-schema.ts`, перенос старой `db.json` — `db-import.ts`, общие запросы —
  `rows.ts`. Всё, что меняет базу, идёт через `write()` (одна транзакция,
  без `await` внутри).
- `src/lib/chat-store.ts`, `auth.ts`, `call-store.ts`, `push.ts` — логика.
- `src/lib/apns.ts` — push в iOS (HTTP/2 + ключ .p8), в том числе VoIP-push
  для входящих звонков.
- `src/lib/moderation.ts` — блокировки и жалобы (`/api/block`, `/api/report`).
- `src/lib/bots.ts`, `bot-api.ts`, `bot-updates.ts`, `bot-webhook.ts`, `botfather.ts` —
  боты: их создаёт BotFather, работают они через Bot API (`/bot<токен>/<метод>`).
  Руководство для разработчиков — `docs/bots.md` (на сервере — `/docs/bots`).
- `src/lib/chat-extras.ts` — отложенные и закреплённые сообщения, поиск по
  чату, расшифровки голосовых, закреплённые чаты и папки.
- `src/lib/assistant*.ts` — ИИ-ассистент Kilin (чат с `support`).
- `src/lib/rate-limit.ts` — ограничение попыток входа, регистрации и вопросов Kilin.
- `src/lib/turn.ts` — TURN для звонков (на сервере — свой coturn).
- `src/app/api/events/route.ts` — поток мгновенных обновлений (SSE).
- `src/instrumentation.ts` — фоновая доставка отложенных сообщений.
- `bot/bot.mjs` — Telegram-бот поддержки.
- `deploy/` — установка на сервер, обновление, копии базы, перенос из Upstash.
- `.claude/skills/` — скиллы Claude Code: проектные (`kilin-*`,
  `swift-syntax-check`) и для iOS; каталог — `docs/ios-skills.md`,
  памятки — `CLAUDE.md` и `ios-app/CLAUDE.md`.
- `docs/audit-2026-09.md` — аудит проекта: что исправлено и что осталось.

## Переменные окружения (`/opt/kilin/.env`)

| Переменная | Зачем |
|---|---|
| `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID` | push в iOS (ключ .p8 из Apple Developer); без них push выключен |
| `BOT_TOKEN`, `BOT_ADMIN_ID`, `BOT_SECRET` | бот поддержки |
| `TURN_URLS`, `TURN_SECRET` | свой TURN/STUN (coturn, заполняет `deploy/turn-setup.sh`): временный логин на каждого человека; `TURN_FORCE_RELAY=1` — звук только через сервер. Запасные провайдеры — `METERED_*` / `CLOUDFLARE_TURN_*` |

Секреты в репозиторий не коммитятся: только `.env` на сервере.
