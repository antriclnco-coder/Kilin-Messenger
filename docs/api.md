# API сервера Kilin — справочник

Актуальный контракт между сервером (`src/app/api/*`) и iOS-приложением
(`ios-app/Shared/APIClient.swift`, модели — `ios-app/Shared/Models.swift`).
Сверено с кодом 28.09.2026. Меняете маршрут — правьте этот файл в том же
изменении (порядок действий — скилл `kilin-api-change`).

Исходное ТЗ (`docs/ios-claude-code-prompt.md`, раздел 2) — историческое:
там есть устаревшее (logout через cookie, «APNs ещё нет» и т. п.).

## Общие правила

- Все ответы — JSON. Ошибка — `{ "error": "<текст на русском>" }`;
  приложение переводит его по своему каталогу строк (ключ — русский текст,
  числа в тексте подставляются в `%@`), незнакомый показывает как есть.
  Новая ошибка → её русский текст и переводы добавляются в
  `ios-app/Shared/Localizable.xcstrings`. Коды: 400 — неверные данные,
  401 — нет входа или сессия истекла (приложение выходит из аккаунта),
  403, 404, 409 — конфликт состояния (звонок), 429 — лимит
  (`Retry-After` в секундах), 502/503 — внешний сервис (нейросеть) недоступен.
- Авторизация: `Authorization: Bearer <session>`. Токен приходит в поле
  `session` при входе/регистрации и живёт 30 дней.
- Заголовки приложения с каждым запросом: `X-Kilin-Device`,
  `X-Kilin-System`, `X-Kilin-App` (список «Устройства»; только ASCII),
  `X-Kilin-TimeZone` (часовой пояс для ответов Kilin), `Accept-Language`
  (язык интерфейса: `ru`, `uk`, `en`, `de`, `es`, `fr`, `pt`, `it`, `tr`, `pl`).
  Язык нужен серверу только для текстов, которые он пишет сам: «Системные
  уведомления» (входы, завершённые сеансы), ответы Kilin про лимиты и язык
  ответов нейросети (`src/lib/i18n.ts`). Нет заголовка — русский.
- id чатов содержат двоеточия: `dm:<idA>:<idB>` (id по алфавиту),
  `grp:<hex>`, `saved:<userId>`, `sys:<userId>` — в пути всегда percent-encode
  (`APIClient.segment`).
- Время — миллисекунды Unix.
- Все изменения базы на сервере — через `transaction()` (`src/lib/db.ts`).

## Вход, сеансы, профиль

| Метод и путь | Тело / параметры | Ответ |
|---|---|---|
| `POST /api/auth/signup` | `{email, password}` — почта ≤ 254, пароль 8–256 | `{ok, needsUsername: true, session}`; 409 — почта занята; 429 — больше 5 регистраций в час с адреса |
| `POST /api/auth/signin` | `{email, password}` | `{ok, needsUsername, session}`; 401 — неверно; 429 — 10 попыток на почту / 30 на адрес за 15 мин |
| `POST /api/auth/logout` | — (токен из `Authorization`) | `{ok}` |
| `GET /api/auth/sessions` | — | `{sessions: [{id, device, system, app, ip, createdAt, lastActiveAt, current}], canTerminate}`; текущий первым |
| `DELETE /api/auth/sessions` | — | `{ok, count}` — завершить все, кроме текущего; 403, если текущему меньше суток |
| `DELETE /api/auth/sessions/:id` | — | `{ok}`; свой — всегда (это выход), чужой — 403, если текущему меньше суток; 404. Push-токены сеанса удаляются |
| `GET /api/auth/username/available?u=` | — | `{available, reason: string \| null}` |
| `POST /api/auth/username` | `{username, firstName, lastName?, phone?}`: логин `^[a-z0-9_]{3,20}$` (заняты admin, support, moderator, kilin, botfather; оканчивающиеся на `bot` — только для ботов), имя ≤ 40, номер RU/UA/BY, уникален | `{ok, username}` |
| `GET /api/profile` | — | `{profile: {username, firstName, lastName, phone, needsSetup, bio, avatar, emoji, color, gradient, groupInvites, privacy: {lastSeen, calls, accountTtlMonths}}}` |
| `POST /api/profile` | любые из `{firstName, lastName, phone, bio (≤ 280), avatar, emoji, color, gradient, groupInvites, privacy}`; `null` — сбросить; в `privacy` — любые из `{lastSeen, calls, accountTtlMonths}`, неизвестное значение — 400 | `{ok}` |
| `DELETE /api/profile` | `{password}` | `{ok}` — аккаунт удалён (App Store 5.1.1(v)); 5 попыток за 15 мин |
| `GET /api/profile/:username` | — | `{own, profile: {username, firstName, lastName, fullName, phone, bio, avatar, emoji, color, gradient, memberSince, online, lastSeenAt, lastSeenHidden, isContact, isBot?, bot?: {description, commands: [{command, description}]}}}`; `phone` — только если владелец добавил вас в контакты; `isBot`/`bot` — только у ботов |
| `GET /api/users/search?q=` | ≥ 2 символа; логин, имя, фамилия | `{users: [{username, fullName, avatar, emoji, color, gradient, online, isBot?}]}` (до 8; 120 запросов в минуту); `isBot: true` — только у ботов |

`groupInvites` — кто может добавлять в группы: `everyone` (по умолчанию),
`contacts` (только те, кого человек сам добавил в контакты), `nobody`.
Пригласить по ссылке можно всегда.

`privacy` — приватность (`src/lib/privacy.ts`), «контакты» понимаются так же:
- `lastSeen` — кто видит «в сети» и время захода: `everyone` (по
  умолчанию) / `contacts` / `nobody`. Кому не разрешено, получает
  `online: false, lastSeenAt: null, lastSeenHidden: true` (приложение пишет
  «был(а) недавно») — в списке чатов, контактах, профиле, поиске людей и
  участниках группы. Себе и про Kilin видно всегда.
- `calls` — кто может звонить: `everyone` / `contacts` / `nobody`.
  Нельзя — `POST /api/calls {action: "start"}` отвечает 409 с текстом.
- `accountTtlMonths` — удалить аккаунт после стольких месяцев (по 30 дней)
  без входа: `0` (никогда, по умолчанию), `1`, `3`, `6`, `12`. Сервер
  проверяет раз в час (`src/instrumentation.ts`); удаление — как
  `DELETE /api/profile`, только без пароля.

Старые сборки приложения `privacy` и `lastSeenHidden` не читают: они видят
«не в сети» без времени.

Аватар — data-URL картинки (`data:image/...`, строка ≤ 300 000, SVG не
принимается). Цвет — из `AVATAR_COLORS`, градиент — индекс 0–5, эмодзи —
один графем (`src/lib/palette.ts`).

## Контакты, блокировки, жалобы

| Метод и путь | Тело | Ответ |
|---|---|---|
| `GET /api/contacts` | — | `{contacts: [{username, firstName, lastName, fullName, phone, avatar, emoji, color, gradient, online, lastSeenAt, lastSeenHidden}]}` |
| `POST /api/contacts` | `{username}` или `{phone}` (по номеру — 30 в час) | `{ok, contact}`; 404 — не нашли |
| `DELETE /api/contacts` | `{username}` | `{ok}` |
| `GET /api/block` | — | `{usernames: []}` |
| `POST` / `DELETE /api/block` | `{username}` | `{ok}`; Kilin заблокировать нельзя |
| `POST /api/report` | `{chatId?, messageId?, username?, reason}` | `{ok}`; уходит админу в Telegram; 20 в час |

Блокировка односторонняя: ни отправить, ни переслать, ни позвонить в
личку в любую сторону. В группу заблокированного (и заблокировавшего)
добавить нельзя; в общих группах переписка не ограничивается.

## Чаты

`GET /api/chats[?system=1][&channels=1]` → `{chats: [ChatSummary], folders: [{id, name, emoji, chatIds}]}`.

```
ChatSummary {
  id, kind: "dm" | "group" | "saved" | "system",
  name,                 // логин собеседника или название группы; у Kilin — "support"
  fullName,             // «Имя Фамилия» собеседника или null
  online, lastSeenAt, lastSeenHidden,   // lastSeenHidden — собеседник скрыл время
  avatar, emoji, color, gradient,
  membersCount, muted, typing: [username],
  typingActivity: [{username, kind: "text"|"voice"|"video"}],  // печатает / голосовое / кружок
  lastMessage: {text, timestamp, isOwn, read, attachment: "image"|"video"|"audio"|null} | null,
  unread, stranger, memberSince, pinned,
  isBot?,               // собеседник — бот (только у ботов)
  mentions,              // непрочитанные сообщения группы с @вашим_логином
  channel?               // только у kind "channel": {username: string | null, role: "owner" | "admin" | "subscriber", canPost, rights: {post, edit, delete, invite, manage}, protectedContent}
}
```

`kind: "channel"` — канал (см. «Каналы»); `name` — название, `membersCount` —
подписчики. Каналы отдаются только с `?channels=1`: старые сборки не знают
вид `channel`, поэтому без параметра каналов в списке нет.

Сервер сам заводит каждому «Избранное» и чат с Kilin. Порядок: закреплённые
пользователем, затем «Системные уведомления», «Избранное», Kilin, остальные
по свежести. Пустой личный чат виден только тому, кто его открыл.
Наступившие отложенные сообщения доставляются и при этом запросе.

«Системные уведомления» (`kind: "system"`, id `sys:<userId>`, название
«Системные уведомления», emoji 🔔) — служебный чат только для чтения: вход
в аккаунт (устройство, система, приложение, IP), завершённые с другого
устройства сеансы, приветствие при создании. Сервер заводит его и отдаёт в
списке только с `?system=1` (новые сборки; старые приняли бы его за личку).
Отправитель сообщений — `system`. Писать и пересылать туда нельзя (400),
удалять можно любое сообщение. Новые сборки iOS не показывают «Избранное»
в списке (оно открывается из профиля), но пересылка и «Поделиться» его видят.

| Метод и путь | Тело | Ответ |
|---|---|---|
| `POST /api/chats` | `{username}` — личный (себе — «Избранное»); `{title, members: [username]}` — группа (до 50) | `{ok, chatId}`; у группы ещё `skipped: [username]` — кого нельзя добавить (`groupInvites`, блокировка), и `notice` — готовый текст об этом |
| `GET /api/chats/:id` | — | `{chat: {id, kind, title, avatar, emoji, color, gradient, membersCount, muted, isAdmin, inviteCode, members: [{id, username, fullName, avatar, emoji, color, gradient, admin, online, isBot?}], bot?: {description, commands: [{command, description}]}}}`; `inviteCode` — только админу и если ссылку уже создали; `bot` — только у личного чата с ботом |
| `POST /api/chats/:id` | `{action}`: `mute`/`unmute`, `pin`/`unpin` (до 10), `update` `{title?, avatar?, emoji?, color?, gradient?}`, `addMembers` `{usernames}` → `{ok, added, skipped}` (все пропущены — 400 с объяснением), `removeMember` `{memberId}`, `setAdmin` `{memberId, admin}`, `leave`, `inviteLink` → `{ok, code}` (действующая ссылка или новая), `resetInviteLink` → `{ok, code}` (старая перестаёт работать) | `{ok}`; действия с группой — только админ |
| `POST /api/chats/:id/typing` | необязательно `{kind: "text" \| "voice" \| "video" \| "stop"}` (без тела — `text`) | `{ok}`; метка живёт 5 с, `stop` снимает; иное — 400 |
| `GET /api/chats/:id/search?q=` | до 100 символов | `{results: [{id, text, sender, isOwn, timestamp, attachment, fromEnd}]}` — новые первыми, до 50 |
| `GET /api/search?q=` | поиск по всем своим чатам, 2–100 символов; 60 в минуту | `{results: [{chatId, chatKind, chatName, id, text, sender, isOwn, timestamp, attachment, fromEnd}]}` — новые первыми, до 50 |
| `GET /api/invite/:code` | ссылка-приглашение; 30 в минуту | `{invite: {kind: "group" \| "channel", description, code, chatId, title, avatar, emoji, color, gradient, membersCount, isMember}}`; `description` — только у канала; 404 — ссылка недействительна |
| `POST /api/invite/:code` | — | `{ok, chatId}` — вступил или подписался (уже участник — тоже ok); 400 — ссылка недействительна, группа полна, вас удалили из канала |

Ссылка-приглашение для людей — `https://<сервер>/join/<code>`: страница
открывает `kilin://join/<code>` в приложении. Упоминание — `@логин` в
тексте сообщения группы (без учёта регистра): упомянутому push приходит,
даже если чат у него без звука (текст — «Упомянул(а) вас: …»).
| `GET /api/folders` | — | `{folders}` |
| `PUT /api/folders` | `{folders: [{id?, name (≤ 24), emoji?, chatIds}]}` — весь список, до 10 | `{ok, folders}` |

## Каналы

Канал — чат вида `channel` (`chn:<случайный id>`): пишут владелец и админы с
правом публикации, остальные — подписчики (читают, ставят реакции, видят
просмотры). Публичный канал имеет имя `@username` (латиница, цифры, `_`,
5–32 символа, с буквы; без учёта регистра; не занято ни каналом, ни человеком,
не служебное): его находят поиском и открывают по ссылке
`https://<сервер>/c/<имя>` (страница открывает `kilin://channel/<имя>`).
Частный канал — только по ссылке-приглашению (та же `/join/<код>` и
`/api/invite/:code`, что у групп). Посты публичного канала можно читать без
подписки. Логика — `src/lib/channels.ts`.

Роли: **владелец** (создатель, все права), **админ** (права `rights` —
`post` публиковать, `edit` править и закреплять чужие посты, `delete` удалять
чужие, `invite` добавлять людей и делать ссылку, `manage` менять канал и
удалять подписчиков), **подписчик**. Своё сообщение автор правит и удаляет,
пока у него есть право `post`.

`Message` в канале — от имени канала: `sender` — название канала,
`senderAvatar/Emoji/Color/Gradient` — его внешний вид, `read` всегда `true`,
и два поля: `views` — уникальные просмотры (каждый человек — один раз; сам
автор не считается) и `signature` — логин автора, если в канале включены
подписи (иначе `null`). Реакции — как везде. Текст поста — до 10 000 символов.
В каналах нет «печатает» и «кто прочитал» (403 у `readers`).

| Метод и путь | Тело | Ответ |
|---|---|---|
| `POST /api/chats` | `{kind: "channel", title (≤ 60), description? (≤ 255), username?, avatar?, emoji?, color?, gradient?}` — с `username` канал публичный; 10 в час, до 10 своих каналов | `{ok, chatId}` |
| `GET /api/chats/:id` | — | для канала: `{chat: {kind: "channel", title, membersCount (подписчики), isAdmin, inviteCode (при праве invite), members: [админы и владелец: {…, role, rights}], channel: {username, description, signatures, protectedContent, role, rights: {post, edit, delete, invite, manage}}}}` — подписчиков в `members` нет |
| `POST /api/chats/:id` | `{action: "update", title?, description?, username? (null — сделать частным), avatar?, emoji?, color?, gradient?, signatures?, protectedContent?}` | право `manage` |
| | `{action: "addMembers", usernames}` | право `invite`; как у групп (`groupInvites`, чёрный список канала пропускается); до 100 за раз |
| | `{action: "removeMember", memberId}` / `{action: "unbanMember", memberId}` | право `manage`: удалить подписчика — он в чёрном списке и не вернётся ни по имени, ни по ссылке; админа удаляет только владелец |
| | `{action: "setAdmin", memberId, admin, rights?: {post, edit, delete, invite, manage}}` | только владелец; без `rights` — `post, edit, delete, invite`; хотя бы одно право |
| | `{action: "transferOwner", memberId}` | только владелец; прежний становится админом со всеми правами |
| | `{action: "deleteChannel"}` | только владелец; вместе с постами и именем |
| | `{action: "leave"}` | подписчик и админ; владелец — 400 (передать или удалить) |
| | `mute` / `unmute` / `pin` / `unpin` / `inviteLink` / `resetInviteLink` | как у групп; ссылкой управляет админ с правом `invite` |
| `GET /api/chats/:id/members?filter=subscribers\|admins\|banned&offset=0&limit=50` | — | `{members: [{id, username, fullName, avatar, emoji, color, gradient, role, rights}], total}`; только админам, `limit` до 100 |
| `POST /api/chats/:id/views` | `{ids: [id поста]}` до 100 | `{ok}` — отметить просмотры (только подписчик; 120 в минуту) |
| `GET /api/channels/:username` | — | `{channel: {chatId, username, title, description, avatar, emoji, color, gradient, subscribers, isMember}}` — карточка публичного канала; 404 — нет такого |
| `POST /api/channels/:username` | — | `{ok, chatId}` — подписаться (30 в минуту); 400 — вас удалили из канала или он полон |
| `GET /api/channels/:username/messages?limit=30` | — | `{channel, messages, total, pinned}` — посты без подписки (до 50), только чтение: просмотры и «прочитано» не считаются; вложения отдаются по обычному `.../media` |
| `GET /api/search/channels?q=` | 2–64 символа; 60 в минуту | `{channels: [карточка как в GET /api/channels/:username]}` — публичные каналы по имени, названию и описанию, до 20 |
| `GET /api/channel-username?username=[&chatId=]` | — | `{available, reason}` — свободно ли имя (для своего канала — `chatId`) |

- Публиковать (`POST .../messages`, в том числе отложенное `sendAt`) может
  только владелец и админ с правом `post`, иначе 400 «В канал пишут только
  админы»; не чаще 20 постов в минуту от одного автора.
- Править (`edit`), удалять (`delete`) и закреплять (`pin`) чужие посты
  можно с правами `edit`, `delete` и `edit`.
- `protectedContent: true` — пересылать посты канала нельзя (400).
  Пересылка из канала подписана названием канала (`forwardedFrom`).
- Push подписчикам приходит порциями от имени канала: заголовок — название
  канала, текст — пост; у канала без звука (`mute`) push не идёт.
- Жалоба на канал — `POST /api/report {chatId, reason}` (публичный канал —
  без подписки, закрытый — только участнику).
- Заблокировать канал администрацией — `node deploy/channel-ban.mjs @имя`:
  он пропадает из поиска и списков, посты не отдаются, писать нельзя.
- Владелец удалил аккаунт — канал получает самый давний админ (нет админов —
  канал удаляется); подписчик — просто выходит.
- Предел подписчиков — `KILIN_CHANNEL_MAX_SUBSCRIBERS` (50 000).

## Сообщения

`GET /api/chats/:id/messages?limit=N[&read=1][&compact=1]` →
`{messages: [Message], typing, typingActivity, total, pinned, scheduled}`.
`limit` — только последние N (всего — `total`); `read=1` — отметить
прочитанным (только когда чат на экране и приложение активно);
`compact=1` — `senderAvatar: null` у всех сообщений: фото-аватарка отправителя —
до 300 КБ, и в ответе на 200 сообщений она повторялась 200 раз (десятки МБ на
каждое новое сообщение). iOS-клиент всегда шлёт `compact=1` и берёт аватарки
участников группы из `GET /api/chats/:id` → `members[].avatar`. Без параметра —
по-старому (старые сборки).

```
Message {
  id, text, timestamp, sender,          // sender — логин
  senderAvatar, senderEmoji, senderColor, senderGradient,
  isOwn, read,                          // read своих — прочитано собеседником
  reactions: [{emoji, count, mine}],
  reply: {id, sender, text, attachment} | null,
  attachment: {kind: "image"|"video"|"audio", name, url, width?, height?, round?} | null,
  edited, forwardedFrom, transcript, albumId,
  views?, signature?,                   // только в каналах, см. «Каналы»
  senderIsBot?, buttons?                // только у сообщений ботов, см. «Боты»
}
pinned:    [{id, text, sender, attachment, timestamp}]   // последнее закреплённое первым
scheduled: [{id, text, sendAt, attachment, replyTo}]     // только свои
```

`POST /api/chats/:id/messages`:
`{text, replyTo?, attachment?: {kind, dataUrl, name, width?, height?, round?}, clientId?, sendAt?, albumId?}`
→ `{ok, id}` или для отложенного `{ok, scheduledId, sendAt}`.

- Текст ≤ 4096 символов; в чат с Kilin — ≤ 8000; пост канала — ≤ 10 000. В превью списка
  чатов (`lastMessage.text`) и в push длинный текст обрезан до начала.
- Текст — Markdown (жирный, курсив, `код`, ~~зачёркнутый~~) плюс спойлер
  `||текст||`: приложение скрывает его до нажатия, в push он заменяется на `░`.
- Вложение — data-URL в JSON; лимиты по длине строки: фото ≤ 1 500 000,
  видео ≤ 6 000 000, аудио ≤ 1 500 000. SVG не принимается. iOS шлёт
  `image/jpeg`, `video/mp4`, `audio/mp4`.
- `round: true` — только у `video`: видеосообщение («кружок», квадратное
  видео, клиент рисует кругом). В ответах — `attachment.round: true`, в
  превью и push — «Видеосообщение». Старые сборки видят обычное видео.
- `clientId` (8–64, `[A-Za-z0-9_.:-]`) — повтор не создаёт дубль и вернёт
  тот же `id` (очередь `Outbox`).
- `sendAt` в будущем (≥ +20 с, ≤ год) — отложенное, до 50 на чат.
- `albumId` (8–64, `[A-Za-z0-9_-]`) — фото/видео одного альбома; push
  только по первому; удаление любого удаляет весь альбом.

| Метод и путь | Тело | Что делает |
|---|---|---|
| `POST .../messages/:mid/edit` | `{text}` | только свои |
| `POST .../messages/:mid/delete` | — | свои; в чате с Kilin — и его ответы |
| `POST .../messages/:mid/reactions` | `{emoji}` | переключить; только 👍 ❤️ 😂 😮 😢 🔥 🎉 |
| `POST .../messages/:mid/forward` | `{chatId}` | копия в другой чат → `{ok, chatId}`; блокировка действует |
| `POST .../messages/:mid/pin` | `{pinned}` | в группе — только админ; до 20 |
| `POST .../messages/:mid/transcript` | `{text}` | расшифровка голосового (≤ 4000); чужую перезаписывает только автор |
| `GET .../messages/:mid/readers` | — | `{readers: [{username, fullName, avatar, emoji, color, gradient}], total}` — кто дочитал до своего сообщения (`total` — сколько участников могли прочитать); чужое — 403 |
| `GET .../messages/:mid/media` | — | байты файла: Bearer, `Range` (206), `Cache-Control: immutable`, `nosniff`, CSP `sandbox` |
| `POST .../messages/:mid/callback` | `{data}` | нажатие кнопки под сообщением бота → `{ok, answer: {text, alert, url} \| null}`; см. «Боты» |
| `POST /api/chats/:id/scheduled/:sid` | `{action: "sendNow"}` / `{action: "reschedule", sendAt}` | отложенное |
| `DELETE /api/chats/:id/scheduled/:sid` | — | отменить |

## Боты

Пользователи создают ботов через служебного бота **BotFather** (логин
`botfather`, id `botfather`; обычный пользователь `is_bot`, найти можно
поиском): `/newbot`, `/mybots`, `/revoke`, `/setname`, `/setdescription`,
`/setcommands`, `/setuserpic`, `/setprivacy`, `/deletebot`. Бот — запись
`users` с `is_bot = 1` (нельзя войти) и строка `bots`; логин оканчивается на
`bot`, такие логины людям не выдаются. Токен `<число>:<секрет>` показывается
один раз, в базе — SHA-256 секрета. Полное руководство для разработчиков
(Bot API, события, кнопки, вебхуки, примеры) — `docs/bots.md`, на сервере —
`GET /docs/bots`.

**Что видит приложение:**

- `isBot: true` — у собеседника в `ChatSummary`, в результатах поиска, в
  профиле и у участников (только у ботов). Профиль бота и информация о личном
  чате с ботом содержат `bot: {description, commands}`; команды — подсказка при
  вводе «/». «Запустить» — обычное сообщение `/start`.
- Сообщения бота — обычные `Message` с `senderIsBot: true` и необязательным
  `buttons: [[{text, data?, url?}]]` (строки кнопок). `data` — то, что
  вернётся боту, `url` — ссылка `http(s)`, которую открывает клиент.
- `POST /api/chats/:id/messages/:mid/callback` `{data}` — нажатие кнопки:
  боту уходит событие `callback_query`, сервер ждёт `answerCallbackQuery`
  до ~3,5 с. Ответ `{ok, answer: {text, alert, url} | null}` — подсказка
  (`alert: true` — окно вместо всплывающей строки). 400 — такой кнопки нет;
  404 — чат или сообщение не найдены; 60 нажатий в минуту.
- Бот не может писать первым (пока человек не отправил ему сообщение — обычно
  `/start`), не слышит других ботов, ему нельзя позвонить (409). Блокировка
  бота работает как у любого пользователя (`/api/block`).
- Правка бота своих сообщений (`editMessageText`) не ставит `edited`.

**Bot API** (для программ ботов, токен в адресе): `/bot<токен>/<метод>` (или
`/bot/<токен>/<метод>`), ответ `{ok, result}` / `{ok: false, error_code,
description}`. Методы: `getMe`, `getUpdates`, `setWebhook`, `deleteWebhook`,
`getWebhookInfo`, `sendMessage`, `sendPhoto`, `sendVideo`, `sendVideoNote`,
`sendVoice`, `sendChatAction`, `editMessageText`, `editMessageReplyMarkup`,
`deleteMessage`, `answerCallbackQuery`, `setMyCommands`, `getMyCommands`,
`deleteMyCommands`, `setMyName`, `setMyDescription`, `getMyDescription`,
`getChat`, `getChatMember`, `leaveChat`, `getFile`. Файлы —
`/file/bot<токен>/files/<file_id>`. Лимиты: 60 запросов в секунду на бота,
30 сообщений за 10 секунд в один чат, 30 неверных токенов в минуту с адреса.
Подробности — `docs/bots.md`.

Ограничения: до 20 ботов на человека, `/newbot` — 5 в час; удаление
аккаунта владельца удаляет и его ботов.

## Kilin (ИИ-ассистент)

Чат `dm:<свой id>:support` (id по алфавиту). Пишут обычным
`POST .../messages`; сервер сам отвечает от `support` через ~0,7 с
(альбом — 3 с; голосовое ждёт расшифровку с iPhone до 25 с). Нейросеть
вызывает сервер (`src/lib/assistant*.ts`), ключ — только в `.env` сервера.

- Интернет: Kilin сам ищет (`web_search`) и открывает страницы (`open_url`)
  через свой «браузер» сервера (`src/lib/web-tools.ts`, без ключей:
  DuckDuckGo → Bing → Mojeek → Википедия). Внутренние адреса сервера
  закрыты. Выключить — `KILIN_AI_WEB=0`.
- `GET /api/chats/:id/assistant` — поток SSE хода ответа:
  `state {id, phase: waiting|thinking|writing, text, activity?}` (`activity` —
  что Kilin делает: «Ищу: …», «Читаю сайт…»), `delta {id, text}`,
  `done {id, messageId|null}`, `error {id, message}`, `idle {}`;
  `: ping` раз в 15 с, соединение до 5 мин.
- `POST /api/chats/:id/assistant` `{action: "stop" | "regenerate"}`.
- `DELETE /api/chats/:id/assistant` — очистить переписку.
- `GET /api/assistant/models` → `{models, current, default}`;
  `POST /api/assistant/models` `{model: string | null}` — только модель из
  списка API (скрытое меню iOS: 5 нажатий на версию). 503 — нет ключа.
- Лимиты на человека: `KILIN_AI_HOURLY_LIMIT` (60), `KILIN_AI_DAILY_LIMIT` (300).
- Учёт затрат: каждый ответ Kilin пишется в таблицу `ai_usage` (модель,
  токены, стоимость в миллионных долях доллара; `src/lib/ai-usage.ts`).
  Токены берутся из ответа API, а если прокси их не присылает — оцениваются
  по длине текста (`estimated = 1`, без рассуждений модели). Сводка —
  `node deploy/ai-usage.mjs`. Цена — по официальному прайсу модели или
  `KILIN_AI_PRICE_IN`/`KILIN_AI_PRICE_OUT` ($ за 1 млн токенов), курс —
  `KILIN_FX_RUB` (84).

## Тарифы (Kilin Plus)

Покупка пока закрыта: у всех тариф `free`, кнопка в приложении неактивна.
Ограничений по тарифу нет — действуют прежние лимиты Kilin. Каталог, цену и
тексты отдаёт сервер (`src/lib/plans.ts`); пока он не ответил и на серверах
без этого маршрута приложение показывает встроенный каталог
(`PlanOverview.fallback` в `Shared/Models.swift`) — при правке текстов
менять оба места.

| Метод и путь | Тело | Ответ |
|---|---|---|
| `GET /api/plan` | — | `{visible, current: {id: "free" \| "plus", until: мс \| null}, plans: [{id, name, tagline, price: {amount, currency: "RUB", period: "month"} \| null, features: [{id, icon, title, text}]}], compare: [{title, free, plus}], purchase: {available, note}, footnote, notify, usage: {answersToday, answersMonth}}` |
| `POST /api/plan` | `{notify: boolean}` | `{ok, notify}` — «сообщить, когда откроется» (включить/выключить; 30 в час) |

- `icon` — имя значка SF Symbols; в `compare` значение — `"yes"`, `"no"` или
  короткий текст.
- `purchase.available` — сейчас всегда `false`; станет `true` вместе с оплатой
  (StoreKit + уведомления App Store, которые выставят `users.plan`/`plan_until`).
  Пока в приложении нет оплаты, кнопка остаётся неактивной при любом ответе
  (`PlanStore.purchaseImplemented`).
- `visible: false` (`KILIN_PLANS_HIDDEN=1` на сервере) — приложение прячет
  карточку «Kilin Plus» в настройках (например, на время проверки App Store).
- `notify` — человек просил сообщить об открытии (`users.plan_notify` — время
  просьбы; список для рассылки).
- `usage` — сколько ответов Kilin человек получил сегодня и в этом месяце
  (по Москве), из `ai_usage`.
- Выдать Plus вручную (посмотреть экран «подключён»), на сервере:
  `cd /opt/kilin && node -e "const D=require('better-sqlite3');new D('.data/kilin.db').prepare(\"UPDATE users SET plan='plus', plan_until=? WHERE username=?\").run(Date.now()+30*864e5,'логин')"`.

## Звонки (аудио, WebRTC; сигналинг опросом + событие потока)

Звонить можно только в личном чате двух людей (не в группе, не в
«Избранное», не Kilin) и не при блокировке.

- `GET /api/calls/ice-servers` → `{iceServers: [{urls, username?, credential?}], iceTransportPolicy?: "relay"}`.
  Первым — STUN своего сервера (`stun:<IP>:3478`), затем свой TURN с
  временным логином на сутки (`username = "<срок>:<id пользователя>"`,
  пароль — HMAC-SHA1 от `TURN_SECRET`, схема TURN REST API), затем запасные
  провайдеры, если заданы. `iceTransportPolicy: "relay"` — только через TURN
  (включается `TURN_FORCE_RELAY=1`).
- `GET /api/calls[?chatId=]` — без `chatId` ищет входящий. Ответ
  `{call: null, ice: []}` или
  `{call: {id, chatId, status: ringing|active|ended, role: from|to, rev, endedBy, lost, unanswered, restartSeq, offer, answer}, ice: [...]}`.
  Каждый GET — ещё и heartbeat: сторона «пропала» (`lost`), если не
  опрашивала 25 с, пока звонит, и 45 с в разговоре. Без ответа 45 с —
  `ended` с `unanswered: true` (у принимающего — push «Пропущенный звонок»).
  `restartSeq` растёт, когда принимающий просит перезапустить соединение.
- `POST /api/calls` `{action, chatId, ...}`:
  - `start {sdp: {type: "offer", sdp}}` → `{ok, call: {id, chatId}}` (409 — занято / нельзя звонить: блокировка или `privacy.calls` собеседника);
  - `answer {sdp: {type: "answer", sdp}, rev}` — ответ на offer с номером `rev`;
  - `reoffer {sdp}` → `{ok, rev}` — звонящий перезапускает ICE (сменилась сеть);
  - `restart` — принимающий просит звонящего о `reoffer` (409 — не в разговоре);
  - `ice {candidate: {candidate, sdpMid?, sdpMLineIndex?}}` (400 — кривой кандидат);
  - `decline`, `cancel`, `end`.
  SDP — до 100 000 символов, тип строго `offer`/`answer`.

Клиент: answer применяет только к последнему своему offer (`rev`);
связь пропала — звонящий делает `reoffer`, принимающий — `restart`;
не соединилось за 30 с или не восстановилось за 40 с — звонок заканчивается.

## Push (APNs)

- `POST /api/push/apns` `{token: hex, kind: "alert"|"voip", environment: "sandbox"|"production", bundleId}` → `{ok}`.
  Токен привязывается к пользователю и сеансу.
- `DELETE /api/push/apns` `{token}` → `{ok}` — удаляет только свой токен.
- Сообщение: `aps.alert {title, body}`, `badge`, `mutable-content: 1`,
  `thread-id: chatId`, `category: "MESSAGE"` (звонок без VoIP-токена — `CALL`,
  «Системные уведомления» — `NOTICE`: без «Ответить», заголовок «Системные уведомления»);
  поля `chatId`, `messageId`, `sender` (логин), `group` (название группы).
- VoIP: `{callId, chatId, caller}`, `apns-expiration: 0`.
- Мёртвые токены (410, `BadDeviceToken`, `Unregistered`,
  `DeviceTokenNotForTopic`) сервер удаляет сам.

## Поток событий

`GET /api/events` — SSE: `event: ready` при подключении, `event: change`
при любом изменении данных (сами данные не приходят — клиент перечитывает),
`event: call` — изменился звонок этого человека (входящий, ответ, ICE-кандидат,
конец): опросить `/api/calls` сразу. `: ping` раз в 15 с, соединение до 5 мин.
Открытый поток отмечает «в сети». Неизвестные события клиент пропускает.

## Служебное

- `GET /api/health` → `{ok: true}` — для скриптов и мониторинга.
- `GET /profile/:username` — HTML-страница, открывает
  `kilin://profile/<username>` (ссылка «Поделиться профилем»).
- `GET /c/:username` — HTML-страница, открывает `kilin://channel/<username>`
  (ссылка на публичный канал).
- `GET /docs/bots` — руководство для разработчиков ботов (страница из `docs/bots.md`).
- `/bot<токен>/<метод>` и `/file/bot<токен>/<путь>` — Bot API для ботов (не для
  приложения), см. раздел «Боты».
- `POST /api/bot/reply` `{secret, username, text (≤ 4096)}` — только для
  `bot/bot.mjs` (`BOT_SECRET`): сообщение человеку в чат с Kilin от имени
  Kilin + push.
