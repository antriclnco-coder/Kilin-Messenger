# Kilin Messenger (beta)

Веб-мессенджер: личные чаты и группы, фото, видео, голосовые, реакции,
ответы и пересылка, аудиозвонки (WebRTC), push-уведомления и установка
на экран «Домой». Next.js 16 (App Router) + TypeScript + Tailwind 4.

## Команды

```bash
npm run dev     # разработка
npm run build   # сборка
npm run lint    # ESLint
./start.sh      # запуск на своём сервере: сайт + Telegram-бот поддержки
```

Тестов пока нет.

## Где что лежит

- `src/app/chat/chat-client.tsx` — весь интерфейс чата.
- `src/app/api/*` — API: вход, чаты, сообщения, звонки, push, бот.
- `src/lib/db.ts` — хранилище: Upstash Redis, если заданы
  `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`, иначе файл
  `.data/db.json`. Всё, что меняет базу, идёт через `transaction()`.
- `src/lib/chat-store.ts`, `auth.ts`, `call-store.ts`, `push.ts` — логика.
- `src/lib/rate-limit.ts` — ограничение попыток входа и регистрации.
- `src/components/icons.tsx` — все иконки интерфейса, один скруглённый
  контурный стиль. Новую иконку добавляйте сюда, а не инлайном в компонент.
- `src/components/illustrations.tsx` — иллюстрации пустых состояний.
- `bot/bot.mjs` — Telegram-бот поддержки.
- `skills/` — правила дизайна веб-интерфейса; когда какой читать — в `CLAUDE.md`.
- `.claude/skills/` — скиллы для iOS-разработки (SwiftUI, Liquid Glass,
  Swift 6, CallKit, APNs и др.); каталог и источники — `docs/ios-skills.md`,
  памятка по iOS-коду — `ios-app/CLAUDE.md`.
- `ios-app/` — нативное iOS-приложение (Swift, SwiftUI, Liquid Glass).
  Открывается в Xcode: `ios-app/Kilin.xcodeproj`, инструкция — `ios-app/README.md`.
- `src/lib/apns.ts` — push для iOS (APNs, HTTP/2 + ключ .p8), в том числе
  VoIP-push для входящих звонков.
- `src/lib/moderation.ts` — блокировки и жалобы (`/api/block`, `/api/report`).
- `src/lib/chat-extras.ts` — отложенные и закреплённые сообщения, поиск по
  чату, расшифровки голосовых, закреплённые чаты и папки.
- `src/app/api/events/route.ts` — поток мгновенных обновлений (SSE). На своём
  сервере за nginx нужен `proxy_buffering off` для `/api/events` (сервер и так
  шлёт `X-Accel-Buffering: no`).
- `src/instrumentation.ts` — фоновая доставка отложенных сообщений
  (на своём сервере; на Vercel — при обращениях клиентов).

## Переменные окружения

| Переменная | Зачем |
|---|---|
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | база в Redis (обязательно на Vercel) |
| `BOT_TOKEN`, `BOT_ADMIN_ID`, `BOT_SECRET` | бот поддержки; `start.sh` кладёт их в `.env` |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | push-уведомления (без них ключи создаются в `.data/`) |
| `METERED_*`, `CLOUDFLARE_TURN_*` или `TURN_*` | TURN-сервер для звонков через мобильные сети (`src/lib/turn.ts`) |
| `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_BUNDLE_ID` | push в iOS-приложение (ключ .p8 из Apple Developer); без них iOS-push выключен |

Секреты в репозиторий не коммитятся: только `.env` на сервере или
переменные окружения на хостинге.
