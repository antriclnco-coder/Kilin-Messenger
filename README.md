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
- `skills/` — правила дизайна; их читают при любой работе с интерфейсом.

## Переменные окружения

| Переменная | Зачем |
|---|---|
| `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` | база в Redis (обязательно на Vercel) |
| `BOT_TOKEN`, `BOT_ADMIN_ID`, `BOT_SECRET` | бот поддержки; `start.sh` кладёт их в `.env` |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | push-уведомления (без них ключи создаются в `.data/`) |
| `METERED_*`, `CLOUDFLARE_TURN_*` или `TURN_*` | TURN-сервер для звонков через мобильные сети (`src/lib/turn.ts`) |

Секреты в репозиторий не коммитятся: только `.env` на сервере или
переменные окружения на хостинге.
