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
```

Тестов сервера пока нет; тесты iOS — `ios-app/KilinTests`.

## Где что лежит

- `src/app/api/*` — API: вход, чаты, сообщения, звонки, push, бот.
  Авторизация — заголовок `Authorization: Bearer <session>` из ответа входа.
- `src/app/api/health` — проверка, что сервер жив.
- `src/app/profile/[username]` — ссылка на профиль: открывает приложение
  (`kilin://profile/<username>`).
- `src/lib/db.ts` — хранилище: файл `.data/db.json` (на сервере —
  `/opt/kilin/.data`). Код Upstash Redis остался на случай возврата, он
  включается только переменными `UPSTASH_REDIS_REST_*`. Всё, что меняет
  базу, идёт через `transaction()`.
- `src/lib/chat-store.ts`, `auth.ts`, `call-store.ts`, `push.ts` — логика.
- `src/lib/apns.ts` — push в iOS (HTTP/2 + ключ .p8), в том числе VoIP-push
  для входящих звонков.
- `src/lib/moderation.ts` — блокировки и жалобы (`/api/block`, `/api/report`).
- `src/lib/chat-extras.ts` — отложенные и закреплённые сообщения, поиск по
  чату, расшифровки голосовых, закреплённые чаты и папки.
- `src/lib/rate-limit.ts` — ограничение попыток входа и регистрации.
- `src/lib/turn.ts` — TURN для звонков (на сервере — свой coturn).
- `src/app/api/events/route.ts` — поток мгновенных обновлений (SSE).
- `src/instrumentation.ts` — фоновая доставка отложенных сообщений.
- `bot/bot.mjs` — Telegram-бот поддержки.
- `deploy/` — установка на сервер, обновление, копии базы, перенос из Upstash.
- `.claude/skills/` — скиллы для iOS-разработки; каталог — `docs/ios-skills.md`,
  памятка по iOS-коду — `ios-app/CLAUDE.md`.

## Переменные окружения (`/opt/kilin/.env`)

| Переменная | Зачем |
|---|---|
| `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID` | push в iOS (ключ .p8 из Apple Developer); без них push выключен |
| `BOT_TOKEN`, `BOT_ADMIN_ID`, `BOT_SECRET` | бот поддержки |
| `TURN_URLS`, `TURN_USERNAME`, `TURN_CREDENTIAL` | свой TURN (заполняет `deploy/install.sh`); либо `METERED_*` / `CLOUDFLARE_TURN_*` |

Секреты в репозиторий не коммитятся: только `.env` на сервере.
