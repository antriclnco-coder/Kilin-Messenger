# Промт для Claude Code: нативный iOS-клиент Kilin Messenger

> Как пользоваться: создайте в Xcode пустой проект (iOS App, SwiftUI,
> Swift, имя `Kilin`), откройте терминал в его папке, запустите
> `claude` и вставьте всё, что ниже линии. Перед запуском замените
> `https://YOUR-KILIN-HOST` на адрес вашего сервера.
>
> Это исходное ТЗ: по нему уже собран клиент в `ios-app/`. Пошаговые
> правила разделов 0 и 10 (`PROGRESS.md`, пакет `KilinKit`, кэш SwiftData,
> сборка после каждого шага) выполнены или заменены — действующие решения
> в `ios-app/CLAUDE.md`, при расхождении прав он. Актуальная часть этого
> файла — раздел 2, серверный контракт.

---

# Задача

Ты — ведущий iOS-разработчик. В этой папке — чистый Xcode-проект `Kilin`
(SwiftUI). Построй в нём полноценный нативный iOS-клиент мессенджера
**Kilin Messenger**, который работает с уже существующим сервером
(Next.js API, описан ниже). Делай всё сам, этап за этапом, до рабочего
приложения. Интерфейс — на русском. Дизайн — Apple Liquid Glass по
актуальным правилам Apple (iOS 26/27).

Адрес сервера: `https://YOUR-KILIN-HOST` (если значение не заменено —
спроси меня один раз и продолжай).

## 0. Правила работы

1. **Сначала осмотрись.** Выполни `xcodebuild -version`, `swift --version`,
   `xcrun simctl list devices available`, посмотри структуру проекта и
   `project.pbxproj` (есть ли синхронизируемые папки
   `PBXFileSystemSynchronizedRootGroup` — тогда новые файлы в папке
   приложения подхватываются сами). Ожидается Xcode 27 / Swift 6.4 /
   SDK iOS 27. Если Xcode 26 — всё из iOS 27 не используй вовсе.
2. **Не выдумывай API.** Если не уверен в сигнатуре — проверь по
   документации Apple. Удобный способ из терминала: JSON-версия любой
   страницы, например
   `curl -s https://developer.apple.com/tutorials/data/documentation/swiftui/glasseffectcontainer.json`
   (путь = путь страницы на developer.apple.com + `.json`). Код, который
   не компилируется, не считается сделанным.
3. **Собирай после каждого шага:**
   `xcodebuild -scheme Kilin -destination 'platform=iOS Simulator,name=<доступный iPhone>' build`
   и гоняй тесты (`test`). Ошибки и предупреждения Swift 6 concurrency
   исправляй сразу, не глуши их `@unchecked Sendable` и `nonisolated(unsafe)`
   без веской причины с комментарием.
4. **Веди файлы памяти в корне:** `CLAUDE.md` (архитектура, решения,
   команды сборки) и `PROGRESS.md` (чек-лист этапов ниже, что сделано,
   что заблокировано и почему). Обновляй их в конце каждого этапа.
5. **Git:** если репозитория нет — `git init`. Коммит после каждого
   этапа с понятным сообщением. `.gitignore` для Xcode (DerivedData,
   xcuserdata, `.build`).
6. **Ручные шаги в Xcode** (добавить таргет расширения, capability,
   локальный пакет, если ты не можешь надёжно сделать это правкой
   `project.pbxproj`) — не ломай проект ручной правкой pbxproj наугад.
   Дай мне точную пошаговую инструкцию («File → New → Target →
   Notification Service Extension, имя `KilinNotificationService`…»),
   жди подтверждения и продолжай. Такие шаги собирай пачками, а не по
   одному.
7. **Не задавай лишних вопросов.** Спрашивай только то, без чего нельзя
   продолжить (адрес сервера, Bundle ID / Team ID для подписи). Остальное
   решай сам по этому документу и записывай решение в `CLAUDE.md`.
8. Сторонние зависимости — только WebRTC (`https://github.com/stasel/WebRTC`,
   последняя стабильная версия). Всё остальное — системные фреймворки.

## 1. Платформа и настройки проекта

- Deployment Target: **iOS 26.0**. Сборка — Xcode 27, SDK iOS 27.
  Всё из iOS 27 — только внутри `if #available(iOS 27, *)` с фолбэком.
- Swift 6 language mode, strict concurrency = complete. Default Actor
  Isolation = MainActor, Approachable Concurrency = Yes (как в новых
  проектах Xcode 26+). Тяжёлая работа (сжатие фото/видео, декодирование
  base64, JSON больших лент) — явно вне главного актора (`@concurrent`,
  отдельные `actor`).
- iPhone и iPad. Светлая и тёмная темы. Dynamic Type. VoiceOver-метки
  у всех иконок.
- Локализация через String Catalog (`Localizable.xcstrings`), исходный
  язык — русский; английский добавь вторым.
- Иконка приложения: заготовка под Icon Composer (слои: фон-градиент,
  символ). Опиши мне в `PROGRESS.md`, как доделать её в Icon Composer.

### Структура кода

Весь код, кроме тонкой оболочки приложения, — в локальном Swift-пакете
`Packages/KilinKit` (платформа `.iOS(.v26)`, `swift-tools-version: 6.2`
или новее). Модули:

| Модуль | Что внутри |
|---|---|
| `KilinCore` | модели (Codable, Sendable), `APIClient`, эндпоинты, ошибки, Keychain, `SessionStore`, опросы/синхронизация, SwiftData-кэш, App Group пути |
| `KilinDesign` | палитра аватарок, `AvatarView`, стеклянные компоненты, типографика, SF Symbols-обёртки, `ContentUnavailableView`-заглушки |
| `KilinCalls` | WebRTC-клиент, CallKit, PushKit, сигналинг (зависит от `WebRTC`) |
| `KilinFeatures` | экраны: вход, онбординг, чаты, чат, профиль, группы, настройки, поиск, звонки |

Таргет приложения: `KilinApp.swift`, `AppDelegate` (push, PushKit),
`Info.plist`, entitlements, ассеты. Расширения (этапы 6–7) используют
`KilinCore`.

Архитектура: SwiftUI + Observation (`@Observable` модели-сторы,
`@Environment` для зависимостей), без сторонних архитектурных
библиотек. Навигация — `NavigationStack` с типизированным путём
(`navigationDestination(for:)`), deep link `kilin://chat/<chatId>`.

## 2. Серверный API (общий с веб-клиентом)

> **Раздел исторический** (исходное ТЗ, веб-клиента больше нет). Актуальный
> контракт — [`docs/api.md`](api.md); здесь местами устарело: logout теперь
> по Bearer, APNs на сервере есть, у сообщений есть `limit`/`total` и т. д.

Все ответы — JSON. Ошибка — `{ "error": "<текст на русском>" }` с кодом
400/401/403/404/409/429: показывай `error` пользователю как есть.
`401` на любом запросе → сессия недействительна → удалить токен →
экран входа. `429` → есть заголовок `Retry-After` (секунды).

**Авторизация:** заголовок `Authorization: Bearer <session>`.
Токен приходит в поле `session` при входе/регистрации, живёт 30 дней.
Храни в Keychain с access group, общей с расширениями.
`URLSession` для API — с `httpShouldSetCookies = false`.

**Идентификаторы чатов содержат двоеточия** (`dm:<idA>:<idB>`,
`grp:<hex>`, `saved:<userId>`) — всегда percent-encode как сегмент
пути.

### Вход и профиль

| Метод и путь | Тело / параметры | Ответ |
|---|---|---|
| `POST /api/auth/signup` | `{email, password}` (пароль ≥ 8, почта валидная) | `{ok, needsUsername: true, session}`; 409 — почта занята |
| `POST /api/auth/signin` | `{email, password}` | `{ok, needsUsername, session}`; 401 — неверно |
| `POST /api/auth/logout` | — | `{ok}`. **Сервер читает токен только из cookie:** отправь заголовок `Cookie: kilin_session=<token>`, иначе сессия на сервере не удалится |
| `GET /api/auth/sessions` | — | `{sessions: [{id, device, system, app, ip, createdAt, lastActiveAt, current}], canTerminate}`; текущий сеанс первым. `canTerminate: false` — на этом устройстве вошли меньше суток назад. Сведения об устройстве сервер берёт из заголовков `X-Kilin-Device`, `X-Kilin-System`, `X-Kilin-App` любого запроса |
| `DELETE /api/auth/sessions` | — | `{ok, count}` — завершить все сеансы, кроме текущего; 403, если текущему меньше суток |
| `DELETE /api/auth/sessions/<id>` | — | `{ok}`; свой сеанс — всегда (выход), чужой — 403, если текущему меньше суток; 404 — нет такого. Push-токены завершённого сеанса удаляются |
| `GET /api/auth/username/available?u=<name>` | — | `{available, reason: string\|null}` |
| `POST /api/auth/username` | `{username, firstName, lastName?, phone?}` — логин `^[a-z0-9_]{3,20}$` (зарезервированы admin, support, moderator, kilin), имя обязательно (≤40), фамилия и номер по желанию. Номер — Россия (+7, 10 цифр), Украина (+380, 9), Беларусь (+375, 9), уникален | `{ok, username}` |
| `GET /api/profile` | — | `{profile: {username, firstName, lastName, phone, needsSetup, bio, avatar, emoji, color, gradient}}`; `needsSetup` — нет логина или имени, показать шаг «Как вас зовут» |
| `POST /api/profile` | любые из `{firstName, lastName, phone, bio (≤280), avatar, emoji, color, gradient}`; `null` — сбросить | `{ok}` |
| `GET /api/profile/<username>` | — | `{own, profile: {username, firstName, lastName, fullName, phone, bio, avatar, emoji, color, gradient, memberSince, online, lastSeenAt, isContact}}`; `phone` — только если владелец добавил вас в контакты |
| `GET /api/users/search?q=<text>` | ≥ 2 символа, `@` в начале можно; ищет по логину, имени и фамилии | `{users: [{username, fullName, avatar, emoji, color, gradient, online}]}` (до 8) |
| `GET /api/contacts` | — | `{contacts: [{username, firstName, lastName, fullName, phone, avatar, emoji, color, gradient, online, lastSeenAt}]}` |
| `POST /api/contacts` | `{username}` или `{phone}` (по номеру — 30 в час) | `{ok, contact}`; 404 — не нашли |
| `DELETE /api/contacts` | `{username}` | `{ok}` |

После входа: если `needsUsername == true` — онбординг выбора имени
(проверка доступности с debounce 300 мс), иначе — главный экран.

### Аватарки

`avatar` — **data-URL картинки** (`data:image/jpeg;base64,...`, длина
строки ≤ 300 000). Декодируй в `UIImage` вне главного актора и кэшируй
по хэшу строки. При загрузке своей аватарки: квадратный кроп,
512×512, JPEG, подбирай качество, пока data-URL не влезет в лимит.

Приоритет отображения: фото → эмодзи на фоне → инициалы на фоне.
Фон: градиент (если `gradient` не null) важнее цвета `color`; если оба
null — нейтральный системный.

- Цвета: `#2563eb #dc2626 #059669 #d97706 #7c3aed #db2777 #0d9488 #475569`
- Градиенты (CSS 135° = из левого верхнего в правый нижний), по индексу:
  0 `#667eea→#764ba2`, 1 `#f093fb→#f5576c`, 2 `#4facfe→#00f2fe`,
  3 `#43e97b→#38f9d7`, 4 `#fa709a→#fee140`, 5 `#30cfd0→#330867`
- Эмодзи для выбора: 😀 😎 🤓 🥳 😇 🤩 🦊 🐱 🐼 🐸 🐵 🦄 🚀 ⭐ 🔥 ⚡ 🌈 🎮 🎧 🍕 🌵 🐳 🦋 🍀

### Чаты

`GET /api/chats` → `{chats: [ChatSummary]}`:

```
ChatSummary {
  id, kind: "dm" | "group" | "saved",
  name,               // username собеседника или название группы
  online: Bool, lastSeenAt: ms | null,
  avatar, emoji, color, gradient,
  membersCount, muted: Bool,
  typing: [username],
  lastMessage: { text, timestamp, isOwn, read, attachment: "image"|"video"|"audio"|null } | null,
  unread: Int,
  stranger: Bool,     // личный чат от незнакомца: показать плашку «Вы не знакомы» + «Заблокировать/Пожаловаться»
  memberSince: ms | null
}
```

Особые чаты создаются сервером сами и закрепляются вверху списка:
- «Избранное» (`kind: "saved"`, эмодзи 🔖, градиент 2) — заметки себе.
- Kilin — ИИ-ассистент (бывшая «Поддержка»): собеседник с username
  `support` — показывать имя «Kilin», значок подтверждения
  (`checkmark.seal.fill`) и свой аватар; статус «ИИ-ассистент». Отвечает
  нейросеть — см. «Kilin (ИИ-ассистент)» ниже.

`POST /api/chats`:
- `{username}` → личный чат → `{ok, chatId}`. Собеседник увидит чат только
  после первого сообщения.
- `{title (≤60), members: [username]}` → группа (до 50 человек) →
  `{ok, chatId}`.

`GET /api/chats/<id>` → `{chat: ChatInfo}`:
`{id, kind, title, avatar, emoji, color, gradient, membersCount, muted, isAdmin, members: [{id, username, avatar, emoji, color, gradient, admin, online}]}`

`POST /api/chats/<id>` с `action`:
`mute` / `unmute`; `update` `{title, avatar, emoji, color, gradient}`
(админ группы); `addMembers` `{usernames}`; `removeMember` `{memberId}`;
`setAdmin` `{memberId, admin: Bool}`; `leave`. Ответ `{ok}`.

`POST /api/chats/<id>/typing` — «печатаю»; метка живёт 5 с. Слать не
чаще раза в 3 с, пока пользователь набирает текст.

### Сообщения

`GET /api/chats/<id>/messages[?read=1]` → `{messages: [Message], typing: [username]}`.
Возвращает **всю** ленту, отсортированную по времени (пагинации нет).
`read=1` отмечает прочитанным — передавай его **только** когда чат
открыт на экране и приложение активно.

```
Message {
  id, text, timestamp: ms, sender: username,
  senderAvatar, senderEmoji, senderColor, senderGradient,
  isOwn, read,                                   // read — для своих: прочитано собеседником
  reactions: [{emoji, count, mine}],
  reply: {id, sender, text, attachment} | null,
  attachment: {kind: "image"|"video"|"audio", name, url} | null,   // url относительный
  edited: Bool, forwardedFrom: username | null
}
```

`POST /api/chats/<id>/messages`:
`{text (≤1000), replyTo?: messageId, attachment?: {kind, dataUrl, name, width?, height?}}` → `{ok}`.
Вложение — **data-URL** в JSON, лимиты по **длине строки data-URL**:
фото ≤ 1 500 000, видео ≤ 6 000 000, аудио ≤ 1 500 000 (base64 раздувает
размер в 4/3 — считай с запасом). Фото: HEIC → JPEG, длинная сторона
≤ 2048, подбор качества. Видео: `AVAssetExportSession` (H.264/HEVC, MP4,
среднее качество), при превышении — сообщение «Видео больше 4 МБ».
Голосовые: AAC `.m4a` моно 32–48 кбит/с, MIME `audio/mp4`.

- `POST .../messages/<mid>/edit` `{text}` — только свои.
- `POST .../messages/<mid>/delete` — только свои.
- `POST .../messages/<mid>/reactions` `{emoji}` — переключает реакцию.
  Разрешены только: 👍 ❤️ 😂 😮 😢 🔥 🎉
- `POST .../messages/<mid>/forward` `{chatId: целевой}` → `{ok, chatId}`.
- `GET .../messages/<mid>/media` — байты файла, **нужен Bearer**,
  поддерживает `Range` (206), `Cache-Control: immutable` — кэшируй на
  диск навсегда по `messageId`. Видео и аудио сначала скачивай в кэш,
  потом играй из файла (`AVPlayer` не передаёт Bearer сам).

Текст сообщений — Markdown (GFM + переносы строк): жирный, курсив,
зачёркнутый, `код`, ссылки, списки. Рендер —
`AttributedString(markdown:options:)` с `.inlineOnlyPreservingWhitespace`
+ ручная обработка блоков кода; ссылки кликабельны.

### Звонки (аудио, WebRTC; сигналинг опросом)

`GET /api/calls/ice-servers` → `{iceServers: [{urls, username?, credential?}]}`
(`urls` — строка или массив).

`GET /api/calls[?chatId=<id>]` — без `chatId` ищет входящий звонок.
Ответ: `{call: null, ice: []}` или
```
{ call: { id, chatId, status: "ringing"|"active"|"ended", role: "from"|"to",
          rev: Int, endedBy: "from"|"to"|null, lost: Bool,
          offer: {type, sdp} | null,    // только для role "to"
          answer: {type, sdp} | null }, // только для role "from"
  ice: [ {candidate, sdpMid, sdpMLineIndex, usernameFragment?} ] }
```
Каждый GET — это ещё и heartbeat: без опроса 25 с сторона считается
пропавшей (`lost`). Звонок звонит 45 с. Опрашивай раз в 2 с в покое
(поиск входящего, только когда приложение активно) и раз в 1 с во время
звонка.

`POST /api/calls` `{action, chatId, ...}`:
- `start` `{sdp: offer}` → `{ok, call: {id, chatId}}`; 409 — линия занята.
- `answer` `{sdp: answer, rev}` — `rev` из полученного звонка.
- `reoffer` `{sdp: offer}` → `{ok, rev}` — ICE restart при смене сети;
  принимающий увидит новый `offer` с большим `rev` и должен ответить
  `answer` с этим `rev`.
- `ice` `{candidate: {candidate, sdpMid, sdpMLineIndex}}`.
- `decline` (принимающий отклонил), `cancel` (звонящий передумал до
  ответа), `end` (положить трубку).

Протокол как в веб-клиенте: собрать кандидаты до ~1,5 с (или до первого
relay-кандидата + 300 мс), отправить SDP целиком (non-trickle), после
успешной отправки описания — досылать новые кандидаты через `ice`
(trickle). Кандидаты, пришедшие до `remoteDescription`, держать в очереди.
`bundlePolicy = maxBundle`. Показатели качества: RTT и потери из
`statistics` раз в 2 с → индикатор «хорошая/слабая связь».
Итоговый статус: `lost` → «Связь потеряна»; `endedBy == "to"` у
звонящего до ответа → «Звонок отклонён».

### Push (сейчас на сервере только Web Push)

Серверных эндпоинтов для APNs **ещё нет**. Реализуй клиентскую часть
под такой контракт (серверную часть сделаю отдельно):

- `POST /api/push/apns` `{token: hex, kind: "alert"|"voip", environment: "sandbox"|"production", bundleId}` → `{ok}`
- `DELETE /api/push/apns` `{token}` → `{ok}` (при выходе).
- Payload сообщения: `aps.alert {title, body}`, `aps.mutable-content = 1`,
  `aps.thread-id = chatId`, `aps.category = "MESSAGE"`, свои поля
  `chatId`, `messageId`, `sender`, `senderAvatarUrl?`.
- VoIP payload: `{callId, chatId, caller}`.

Пока эндпоинт отвечает 404 — молча пометь в `SessionStore`, что
серверный push недоступен, и ничего не ломай.

### Чего ещё нет на сервере, но нужно для App Store

Правила App Review 1.2 (контент пользователей) и 5.1.1(v) (удаление
аккаунта). Сделай UI и клиентские вызовы под контракт, скрывай за
флагом, если эндпоинт отвечает 404, и перечисли в `PROGRESS.md`:
- `DELETE /api/profile` — удалить аккаунт (с подтверждением паролем
  `{password}`).
- `POST /api/report` `{chatId, messageId?, username?, reason}`.
- `POST /api/block` / `DELETE /api/block` `{username}`;
  `GET /api/block` → `{usernames: []}`.

### Добавлено позже (сентябрь 2026): общие для веба и iOS

- `GET /api/events` — поток Server-Sent Events. `event: ready` при
  подключении, `event: change` при любом изменении данных (сами данные не
  приходят — клиент перечитывает список и открытый чат), `: ping` раз в
  15 с. Соединение живёт до 5 мин (на Vercel — 50 с), клиент переподключается.
- `POST /api/chats/:id/messages` принимает ещё `clientId` (8–64 символа
  `[A-Za-z0-9_.:-]`: повтор с тем же clientId не создаёт дубль и вернёт
  тот же `id`) и `sendAt` (мс; в будущем, минимум +20 с — сообщение
  отложено: ответ `{ok, scheduledId, sendAt}`).
- Альбомы: `POST .../messages` принимает `albumId` (8–64 символа
  `[A-Za-z0-9_-]`, только у фото и видео). Каждое фото — отдельное
  сообщение с общим `albumId`, подпись — у первого; push уходит только по
  первому. В `GET .../messages` у сообщения `albumId: string|null`:
  подряд идущие фото/видео одного автора с одинаковым `albumId` клиенты
  показывают одной сеткой (раскладка рядов одинаковая: `albumRows` в
  `src/app/chat/album.tsx` и `AlbumLayout.rows` в iOS). Удаление любого
  фото альбома (`.../delete`) удаляет весь альбом.
- `GET .../messages` отдаёт ещё `pinned: [{id,text,sender,attachment,timestamp}]`
  (последнее закреплённое первым) и `scheduled: [{id,text,sendAt,attachment,replyTo}]`
  (только свои). У сообщения — `transcript: string|null`.
- `POST /api/chats/:id/scheduled/:sid` `{action:"sendNow"}` или
  `{action:"reschedule", sendAt}`; `DELETE` — отменить.
- `POST /api/chats/:id/messages/:mid/pin` `{pinned}` — в группе только админ.
- `POST /api/chats/:id/messages/:mid/transcript` `{text}` — расшифровка
  голосового (делает iOS на устройстве, видят все участники).
- `GET /api/chats/:id/search?q=` → `{results: [{id,text,sender,isOwn,timestamp,attachment,fromEnd}]}`,
  новые первыми; `fromEnd` — сколько сообщений после найденного.
- Kilin (ИИ-ассистент), чат `dm:<свой id>:support`. Пишут ему обычным
  `POST .../messages` (текст до 4000 символов вместо 1000, фото — модель их
  видит, голосовые — по расшифровке, которую iOS делает сразу после
  отправки). Ответ сервер пишет в чат сам, от `support`; пока он идёт,
  `support` «печатает». Ход ответа — поток SSE
  `GET /api/chats/:id/assistant`: `state {id, phase: waiting|thinking|writing, text}`
  (снимок), `delta {id, text}` (продолжение), `done {id, messageId|null}`
  (сохранён), `error {id, message}`, `idle {}`; `: ping` раз в 15 с,
  соединение до 5 мин. `POST .../assistant` `{action:"stop"|"regenerate"}`,
  `DELETE .../assistant` — очистить переписку. В чате с Kilin можно
  удалять и его сообщения. Заголовок `X-Kilin-TimeZone` — часовой пояс
  для ответов про время.
- `GET /api/chats` отдаёт ещё `folders: [{id,name,emoji,chatIds}]`, у чата —
  `pinned: bool`. `POST /api/chats/:id` `{action:"pin"|"unpin"}`; папки —
  `GET/PUT /api/folders` `{folders}` (весь список целиком, до 10 папок).

## 3. Синхронизация

Основной путь — поток `/api/events` (см. выше): по сигналу `change`
перечитываются список чатов и открытый чат. Опрос остался запасным:
при живом потоке список — раз в 30 с, чат — раз в 20 с; без потока —
как раньше, раз в 3 и 2 с. Неотправленные сообщения — в очереди на диске
(`Outbox`), с `clientId` против дублей.

- Список чатов: раз в 3 с, пока открыт главный экран и приложение
  активно.
- Открытый чат: раз в 2 с (`read=1`, если чат на экране). Слияние по
  `id`: новые — анимированно вставить, изменённые (`edited`, `reactions`,
  `read`) — обновить, пропавшие — удалить.
- В фоне опросы останавливаются (`scenePhase`). При возврате — сразу
  обновить.
- Кэш: SwiftData в App Group контейнере (чаты, сообщения, черновики по
  чату, очередь неотправленных). Приложение открывается мгновенно из
  кэша, потом обновляет.
- Отправка оптимистичная: пузырь сразу со статусом «отправляется»,
  при ошибке — «не отправлено» с повтором. Очередь переживает перезапуск.
- «В сети» = активность за последние 60 с; иначе «был(а) N мин назад».

## 4. Дизайн: Liquid Glass

Правила Apple (HIG «Materials», «Adopting Liquid Glass»), обязательные
к исполнению:

1. Стекло — **только навигационный слой**: таб-бар, навбар, тулбары,
   плавающие кнопки, панель ввода, листы, меню. Лента, пузыри, список
   чатов — контент, **без стекла**.
2. Сначала стандартные компоненты: `TabView`, `NavigationStack`,
   `.toolbar`, `.sheet`, `Menu`, `.searchable`, `.contextMenu`,
   `.swipeActions`, `Form` — они получают стекло сами. Никаких своих
   фонов у баров (`toolbarBackground` и т. п.) — они ломают эффект и
   scroll edge effect.
3. Своё стекло — `glassEffect(_:in:)`; несколько стеклянных элементов
   рядом — внутри одного `GlassEffectContainer(spacing:)`; стекло на
   стекло не класть.
4. `.regular` по умолчанию; `.clear` — только поверх фото/видео/экрана
   звонка, с затемнением ~35% при светлом фоне.
5. Кнопки: `.buttonStyle(.glass)` — второстепенные,
   `.buttonStyle(.glassProminent)` — главное действие (Отправить,
   Принять). Тинт — только со смыслом.
6. Морфинг — `@Namespace` + `glassEffectID(_:in:)` + `withAnimation`.
7. Формы скругления — концентрические (`.containerConcentric`, где
   применимо).
8. Не переопределяй прозрачность вручную: «Понижение прозрачности»,
   «Увеличение контраста», «Уменьшение движения» и системный ползунок
   вида стекла работают сами. Проверь все экраны в этих режимах.
9. Иконки — SF Symbols, единый вес; у каждой — `accessibilityLabel`.
10. Заголовки секций списков — с заглавной буквы только первое слово
    (система больше не делает их капсом).

### Экраны и где стекло

| Экран / элемент | Реализация |
|---|---|
| Корень | `TabView`: «Чаты», «Звонки», «Настройки» + `Tab(role: .search)` (поиск людей и сообщений). `.tabBarMinimizeBehavior(.onScrollDown)`. На iPad — `.tabViewStyle(.sidebarAdaptable)` |
| Идущий звонок | `.tabViewBottomAccessory` — плашка с именем, таймером, кнопками микрофона и сброса; учитывай `tabViewBottomAccessoryPlacement` (свёрнутый вид) |
| Список чатов | `List` (контент, без стекла): аватар, имя, превью (иконка вложения, «печатает…» анимированно), время, бейдж непрочитанных, иконка «без звука», ✓/✓✓ для своих. Закреплённые «Избранное» и Kilin — сверху. Свайпы: без звука/со звуком, прочитано (открыть с `read=1`), скрыть. Кнопка «Новый чат» в тулбаре → лист: поиск людей, «Создать группу». Pull-to-refresh |
| Шапка чата | `.toolbar`: по центру аватар + имя + статус («в сети», «печатает…», «N участников»), справа кнопка звонка (в личных). Тап по шапке — профиль/инфо группы (лист с зум-переходом `matchedTransitionSource` + `.navigationTransition(.zoom)`) |
| Лента | `ScrollView` + `LazyVStack`, `.defaultScrollAnchor(.bottom)`, разделители по дням (sticky), группировка подряд идущих от одного автора, аватары в группах, «хвостики» у последнего в серии. Пузыри: свои — акцентный цвет, чужие — `secondarySystemBackground`. Реакции под пузырём (капсулы-счётчики, своя — выделена). Цитата ответа, метка «изменено», «Переслано от @user», время и ✓/✓✓ |
| Панель ввода | внизу через `safeAreaBar(edge: .bottom)` (iOS 26; даёт правильный scroll edge effect), содержимое в `GlassEffectContainer`: скрепка (`Menu`: Фото, Камера, Видео), поле `TextField(axis: .vertical)` 1–6 строк, справа микрофон ↔ «Отправить» (морфинг через `glassEffectID`, «Отправить» — `.glassProminent`). Над полем — стеклянная плашка «Ответ на…»/«Редактирование» с крестиком. Черновик сохраняется по чату |
| Кнопка «вниз» | плавающий круг `.glassEffect(.regular.interactive(), in: .circle)` с бейджем новых |
| Меню сообщения | `.contextMenu` с превью пузыря; над ним — ряд из 7 реакций. Действия: Ответить, Копировать, Переслать, Изменить, Удалить, Пожаловаться. Двойной тап — ❤️. Свайп пузыря влево — ответить (с хаптиком) |
| Пересылка | лист со списком чатов и поиском |
| Голосовое | удержание микрофона — запись, свайп влево — отмена, вверх — зафиксировать; волна по уровню; плеер в пузыре: play/pause, волна, длительность, скорость 1×/1.5×/2× |
| Фото/видео | превью в пузыре с правильным соотношением сторон; тап — полноэкранный просмотр (зум-переход, жесты, свайп вниз закрыть), контролы `.glassEffect(.clear)`, «Сохранить», «Поделиться» (`ShareLink`) |
| Профиль, настройки | `Form` `.grouped` в листах `.presentationDetents([.medium, .large])`. Настройки: аватар и редактор аватарки (фото из `PhotosPicker` с кропом / эмодзи / цвет / градиент — сетки со стеклянной подсветкой выбранного), о себе, имя пользователя, уведомления, конфиденциальность (заблокированные), «Удалить аккаунт», «Выйти» |
| Инфо группы | название, аватар (для админа — редактирование), участники с ролями, «Добавить участников», «Без звука», «Покинуть группу»; действия над участником через `Menu` |
| Входящий звонок в приложении | системный экран CallKit; экран разговора — аватар крупно на размытом фоне из его цветов, кнопки в `GlassEffectContainer` (микрофон, динамик через `AVRoutePickerView`, сброс — красный `.glassProminent`), таймер, индикатор качества |
| Пустые состояния | `ContentUnavailableView` с SF Symbol |
| Вход и онбординг | крупный заголовок, поля в `Form`, кнопка `.glassProminent` `.controlSize(.extraLarge)`; фон — мягкий анимированный `MeshGradient` из цветов палитры (контент-слой, не стекло) |

Хаптики — `.sensoryFeedback` (отправка, реакция, начало записи, ответ
свайпом). Анимации — пружинные, уважают «Уменьшение движения».

## 5. Новые возможности iOS 26/27 — используй

iOS 26 (без проверок):
- `glassEffect`, `GlassEffectContainer`, `glassEffectID`,
  `glassEffectUnion`, `.buttonStyle(.glass/.glassProminent)`,
  `ToolbarSpacer`, `scrollEdgeEffectStyle`, `backgroundExtensionEffect`
  (фон шапки профиля на iPad), `tabBarMinimizeBehavior`,
  `tabViewBottomAccessory`, `Tab(role: .search)`.
- `TextEditor` с `AttributedString` + `AttributedTextSelection` —
  режим «форматирование» в поле ввода (жирный/курсив/код/ссылка из
  меню выделения); при отправке конвертируй в Markdown.
- `WebView` + `WebPage` (фреймворк WebKit, SwiftUI-тип) — ссылки из сообщений открываются
  во встроенном просмотре с кнопкой «Открыть в Safari».
- Макрос `@Animatable` — для волны голосового и индикатора «печатает».
- Foundation Models (Apple Intelligence, на устройстве) — **опционально**:
  «Кратко о непрочитанном» в длинных группах и 3 варианта быстрого ответа
  над полем ввода. Только если `SystemLanguageModel.default.availability`
  = доступно и язык поддержан; иначе функция скрыта полностью.

iOS 27 (только внутри `#available(iOS 27, *)`):
- `@State` стал макросом — ничего не делай, просто держи модели как
  `@State private var model = ...Model()`.
- `ForEach { }.reorderable()` (это `DynamicViewContent.reorderable()`) + `reorderContainer(for:isEnabled:move:)` — ручной
  порядок закреплённых чатов (храни порядок локально).
- `swipeActions(edge:allowsFullSwipe:content:onPresentationChanged:)` +
  `swipeActionsContainer()` — свайп «ответить» на пузырях в `LazyVStack`
  (на iOS 26 — свой `DragGesture`).
- `AsyncImage(request:)` + `asyncImageURLSession(_:)` — медиа с
  Bearer-заголовком и HTTP-кэшем (на iOS 26 — свой загрузчик с
  `URLCache`).
- Тулбары: `visibilityPriority(_:)`, `ToolbarOverflowMenu` (Без звука,
  Поиск по чату, Очистить), `topBarPinnedTrailing` для кнопки звонка,
  `toolbarMinimizationBehavior(_:for:)`.
- `alert(error:actions:)` и `confirmationDialog(_:item:...)` — ошибки
  и подтверждения (удалить сообщение, покинуть группу).
- `.crossFade` — переход листа просмотра медиа.
- `ArrangementView` / `ReservedRegion` появились в **iOS 27.1 (бета на
  сентябрь 2026)**. Только если установленный SDK их содержит — адаптивный
  «список + чат» рядом на широких экранах и обход вырезов камеры, за
  `#available(iOS 27.1, *)`. Иначе пропусти и отметь в `PROGRESS.md`.

## 6. Уведомления

- Разрешение запрашивать после онбординга, с экраном-объяснением.
- `UIApplication.registerForRemoteNotifications`, токен → `POST /api/push/apns`.
- Категория `MESSAGE`: действия «Ответить» (`UNTextInputNotificationAction`
  → `POST .../messages` из `AppDelegate`) и «Прочитано».
- **Notification Service Extension** `KilinNotificationService`:
  communication notifications — `INPerson` отправителя с аватаркой
  (из кэша App Group или по `senderAvatarUrl`), `INSendMessageIntent`
  с `conversationIdentifier = chatId`, для групп — `speakableGroupName`,
  донат `INInteraction`, `content.updating(from: intent)`. Capability
  «Communication Notifications», `NSUserActivityTypes` содержит
  `INSendMessageIntent`.
- Бейдж иконки = сумма `unread`. Уведомления группируются по
  `threadIdentifier = chatId`. Тап → deep link в чат.
- В активном приложении — не показывать баннер для открытого чата.

## 7. Звонки: CallKit + PushKit + WebRTC

- `CallManager` (`@Observable`) — единственный источник истины о звонке;
  конечный автомат: idle → outgoing(ringing) → connecting → active →
  ended(reason); incoming(ringing) → connecting → active → ended.
- `CXProvider` (`supportsVideo = false`, `maximumCallsPerCallGroup = 1`,
  `supportedHandleTypes = [.generic]`, handle = username, иконка-шаблон)
  + `CXCallController`. Исходящий — `CXStartCallAction`; ответ, сброс,
  микрофон — через действия CallKit (работает с экрана блокировки,
  AirPods, CarPlay). Звонки попадают в «Недавние».
- **Аудио WebRTC под CallKit:** `RTCAudioSession.sharedInstance().useManualAudio = true`;
  в `provider(_:didActivate:)` — `isAudioEnabled = true`, в `didDeactivate` —
  `false`. Категория `.playAndRecord`, режим `.voiceChat`.
- Входящий, пока приложение активно, — через опрос `GET /api/calls`;
  сразу `reportNewIncomingCall`.
- **PushKit:** `PKPushRegistry` с `.voIP`, токен → `POST /api/push/apns`
  (`kind: "voip"`). На **каждый** VoIP push — немедленно
  `reportNewIncomingCall` (иначе iOS перестанет их доставлять), затем
  параллельно подключение к сигналингу. Если пользователь ответил раньше,
  чем пришёл offer, — не выполняй `CXAnswerCallAction`, пока WebRTC не
  готов.
- Смена сети (`NWPathMonitor`) во время звонка у звонящего → ICE restart
  → `reoffer`. У принимающего — ждать новый offer.
- Вкладка «Звонки»: локальная история (SwiftData): кто, когда,
  входящий/исходящий/пропущенный, длительность; тап — перезвонить.
- Entitlements/Info.plist: Background Modes — `voip`, `audio`,
  `remote-notification`; `NSMicrophoneUsageDescription`.

## 8. Прочее

- Share Extension `KilinShare` (опционально, в конце): поделиться
  фото/текстом из других приложений в выбранный чат.
- Права: `NSCameraUsageDescription`, `NSPhotoLibraryAddUsageDescription`,
  `NSMicrophoneUsageDescription` — понятные тексты на русском.
- Privacy Manifest (`PrivacyInfo.xcprivacy`) с reasons для
  UserDefaults/файловых дат.
- Логи — `os.Logger` с категориями; токен и тексты сообщений в логи
  не писать.
- Никаких секретов в коде. Адрес сервера — в `Config.xcconfig` →
  `Info.plist` (`KILIN_BASE_URL`).

## 9. Тесты

Swift Testing (`@Test`, `#expect`):
- декодирование всех моделей из JSON-фикстур по контракту выше
  (включая `null`-поля и старые записи без `kind` — считать `dm`);
- percent-encoding id чатов с `:`;
- палитра: приоритет фото → эмодзи → инициалы, градиент важнее цвета;
- слияние ленты (вставка/обновление/удаление по `id`);
- проверка лимитов вложений и подбор качества JPEG;
- конечный автомат звонка (переходы, `rev` при reoffer, очередь ICE);
- Markdown-рендер (жирный, ссылки, код).
`APIClient` — через протокол, в тестах — `URLProtocol`-заглушка.
UI-тест: вход → онбординг → отправка сообщения в «Избранное» (на
заглушке сервера).

## 10. Этапы (веди чек-лист в `PROGRESS.md`)

1. **Каркас.** Настройки проекта, пакет `KilinKit`, `CLAUDE.md`,
   `PROGRESS.md`, git. `APIClient`, модели, Keychain, `SessionStore`,
   `Config`. Тесты декодирования. Сборка зелёная.
2. **Вход.** Регистрация, вход, онбординг имени, выход (с `Cookie`),
   обработка 401/429. `TabView` с заглушками вкладок.
3. **Список чатов.** Опрос, кэш SwiftData, аватарки и палитра, особые
   чаты, новый чат, поиск людей, свайпы, `stranger`-плашка.
4. **Чат.** Лента, пузыри, Markdown, отправка (оптимистичная), ответ,
   редактирование, удаление, реакции, пересылка, «печатает…», прочтение,
   черновики, панель ввода со стеклом, кнопка «вниз».
5. **Медиа.** Фото/видео/камера, сжатие под лимиты, загрузка с Bearer,
   дисковый кэш, полноэкранный просмотр, голосовые (запись и плеер).
6. **Группы и профиль.** Создание группы, инфо группы, админские
   действия, профиль пользователя, настройки, редактор аватарки,
   блокировка/жалобы/удаление аккаунта (за флагом).
7. **Уведомления.** APNs-регистрация, категории и действия, NSE с
   communication notifications, бейдж, deep links.
8. **Звонки.** WebRTC + CallKit + PushKit, сигналинг, ICE restart,
   качество связи, `tabViewBottomAccessory`, история звонков.
9. **Новое iOS 26/27.** Всё из раздела 5 (включая опциональные
   Foundation Models и ArrangementView, если доступны).
10. **Полировка.** iPad, доступность (VoiceOver, Dynamic Type, Reduce
    Transparency/Motion, Increase Contrast), тёмная тема, локализация
    EN, Privacy Manifest, производительность (Instruments: прокрутка
    ленты на 1000+ сообщений без подвисаний), Share Extension.
11. **Отчёт.** В `PROGRESS.md`: что сделано, что требует серверных
    доработок (APNs, VoIP push, удаление аккаунта, жалобы, блокировка,
    пагинация ленты, WebSocket, медиа отдельно от JSON), какие ручные
    шаги нужны от меня (подпись, capabilities, ключ APNs, App Store
    Connect).

После каждого этапа: сборка и тесты зелёные → запуск на симуляторе →
коммит → короткий отчёт мне (3–5 строк) → следующий этап без ожидания,
если нет блокирующего вопроса.

Начинай с раздела 0, пункт 1.
