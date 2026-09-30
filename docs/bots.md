# Боты Kilin — руководство разработчика

В Kilin можно создавать своих ботов: автоматических собеседников, которые отвечают на
сообщения, показывают кнопки, работают в группах и каналах. Всё устроено почти как в Telegram:
бота создаёт **BotFather**, у бота есть **токен**, а программа бота общается с Kilin по простому
HTTP-интерфейсу — **Bot API**.

`{{BASE_URL}}` в примерах — адрес сервера Kilin. В приложении BotFather присылает готовые ссылки.

- [Быстрый старт](#быстрый-старт)
- [BotFather: команды](#botfather-команды)
- [Как обращаться к API](#как-обращаться-к-api)
- [Получение сообщений: getUpdates и вебхук](#получение-сообщений)
- [Объекты](#объекты)
- [Методы](#методы)
- [Кнопки под сообщением](#кнопки-под-сообщением)
- [Группы, каналы, приватность](#группы-каналы-приватность)
- [Файлы](#файлы)
- [Примеры кода](#примеры-кода)
- [Ограничения и безопасность](#ограничения-и-безопасность)
- [Отличия от Telegram Bot API](#отличия-от-telegram-bot-api)

## Быстрый старт

1. В приложении откройте **Профиль → «Создать бота»** (или найдите **@botfather** в поиске людей),
   нажмите «Запустить» или отправьте `/start`.
2. Отправьте `/newbot`. BotFather спросит **имя** бота (его увидят в списке чатов) и **логин** —
   латиница, цифры и `_`, 5–20 знаков, обязательно оканчивается на `bot`, например
   `tender_helper_bot`.
3. BotFather пришлёт **токен** вида `1234567890:AbCdEf…`. Это пароль бота — не публикуйте его.
   Токен показывается один раз (в базе хранится только его хэш); потеряли — `/revoke` выпустит
   новый, старый перестанет работать.
4. Проверьте токен:

```bash
BASE_URL={{BASE_URL}}
TOKEN=1234567890:AbCdEf...
curl "$BASE_URL/bot$TOKEN/getMe"
```

```json
{ "ok": true, "result": { "id": "…", "is_bot": true, "first_name": "Помощник", "username": "tender_helper_bot", "can_join_groups": true, "can_read_all_group_messages": false } }
```

5. Напишите своему боту в приложении (найдите его по логину и нажмите «Запустить») и заберите
   сообщение:

```bash
curl "$BASE_URL/bot$TOKEN/getUpdates"
```

6. Ответьте — в `chat_id` подставьте `message.chat.id` из полученного события:

```bash
curl "$BASE_URL/bot$TOKEN/sendMessage" \
  -H 'Content-Type: application/json' \
  -d '{"chat_id":"<chat.id>","text":"Привет! Я бот."}'
```

Готовый бот на Node.js без зависимостей — в разделе [Примеры кода](#примеры-кода).

## BotFather: команды

BotFather отвечает на текстовые команды и кнопки. Команду можно отправить в любой момент —
она прерывает текущий диалог.

| Команда | Что делает |
|---|---|
| `/newbot` | создать бота: имя → логин → токен |
| `/mybots` | список ваших ботов; кнопкой открывается карточка бота со всеми настройками |
| `/revoke` (`/token`) | выпустить новый токен — прежний перестаёт работать сразу |
| `/setname` | сменить имя |
| `/setdescription` | описание: что бот умеет; показывается в пустом чате с ботом и в профиле (до 512 знаков, `-` — убрать) |
| `/setcommands` | список команд для подсказки при вводе «/» — по строке «`команда - описание`» (`-` — убрать все) |
| `/setuserpic` | аватар: фото (до 300 КБ) или один смайлик (`-` — вернуть 🤖) |
| `/setprivacy` | режим приватности в группах (см. [ниже](#группы-каналы-приватность)) |
| `/deletebot` | удалить бота вместе с его сообщениями (нужно ввести «`Удалить @логин`») |
| `/cancel` | отменить текущее действие |
| `/help` | справка |

Ограничения: у одного человека до 20 ботов, создавать можно не чаще 5 в час. Если вы удалите
свой аккаунт, ваши боты удалятся вместе с ним.

Логины на `bot` зарезервированы за ботами — обычный пользователь не может занять такое имя.

## Как обращаться к API

```
{{BASE_URL}}/bot<ТОКЕН>/<метод>
```

Работают и `GET` (параметры в строке запроса), и `POST` с телом:

- `application/json` — как в примерах;
- `application/x-www-form-urlencoded`;
- `multipart/form-data` — удобно для файлов: `curl -F photo=@cat.jpg -F chat_id=… …/sendPhoto`.

Адрес `{{BASE_URL}}/bot/<ТОКЕН>/<метод>` (со слэшем) работает так же.

Ответ всегда JSON:

```json
{ "ok": true, "result": … }
{ "ok": false, "error_code": 400, "description": "Чат не найден или бот в нём не состоит" }
```

`error_code` совпадает с HTTP-статусом. Текст `description` — для человека, а не для сравнения
в коде. Типичные коды: `400` — неверные параметры, `401` — неверный токен, `403` — действие
запрещено (например, пользователь заблокировал бота), `404` — нет такого метода, `409` — конфликт
(включён вебхук, а вы зовёте `getUpdates`), `429` — слишком часто (`parameters.retry_after` —
через сколько секунд повторить).

Лимиты: до 60 запросов в секунду на бота и до 30 сообщений за 10 секунд в один чат. Названия
методов не зависят от регистра (`sendMessage` = `sendmessage`).

Идентификаторы (`message_id`, `chat.id`, `from.id`) — **строки**, храните их как есть.
Время `date` — секунды Unix.

## Получение сообщений

Есть два способа, выбирайте один.

### getUpdates — бот сам спрашивает сервер

`getUpdates` возвращает накопившиеся события. Параметры:

| Параметр | Значение |
|---|---|
| `offset` | `update_id` первого нужного события. Всё, что раньше, считается обработанным и удаляется. Для подтверждения передавайте `update_id` последнего + 1 |
| `limit` | 1–100, по умолчанию 100 |
| `timeout` | 0–50 секунд: если событий нет, запрос ждёт (long polling). Ставьте 25–30 — так бот получает сообщения мгновенно и не нагружает сервер |
| `allowed_updates` | массив, например `["message","callback_query"]` |

События хранятся 24 часа, но не больше 1000 на бота.

### Вебхук — сервер сам присылает события

```bash
curl "$BASE_URL/bot$TOKEN/setWebhook" -H 'Content-Type: application/json' \
  -d '{"url":"https://bot.example.com/kilin","secret_token":"мой-секрет"}'
```

Kilin шлёт каждое событие `POST`-ом с JSON-телом (один `Update`) и заголовком
`X-Kilin-Bot-Api-Secret-Token: <secret_token>` — сверяйте его, чтобы отличать Kilin от чужих запросов.
Ответьте `2xx` — событие считается доставленным. Иначе Kilin повторит запрос с нарастающей паузой
(до минуты); событие, которое не удалось доставить 20 раз, отбрасывается.

- Адрес — только `https://`, публичный (адреса внутренней сети закрыты), порт 443, 80, 8080 или 8443.
- Пока вебхук включён, `getUpdates` отвечает `409`. Снять вебхук: `deleteWebhook`.
- Состояние — `getWebhookInfo` (`url`, `pending_update_count`, `last_error_message`).

## Объекты

### Update

Одно событие; кроме `update_id` в нём ровно одно из полей:

| Поле | Когда |
|---|---|
| `message` | человек написал боту (в личке — любое сообщение; в группе — см. приватность) |
| `edited_message` | человек изменил своё сообщение |
| `callback_query` | человек нажал кнопку под сообщением бота |
| `my_chat_member` | бота добавили в группу или убрали из неё (`new_status`: `member` или `left`) |

### User

```json
{ "id": "…", "is_bot": false, "first_name": "Анна", "last_name": "Петрова", "username": "anna" }
```

### Chat

```json
{ "id": "dm:…", "type": "private", "first_name": "Анна", "username": "anna" }
{ "id": "grp:…", "type": "group", "title": "Тендерный отдел" }
{ "id": "chn:…", "type": "channel", "title": "Новости", "username": "news" }
```

### Message

```json
{
  "message_id": "…",
  "from": { … User … },
  "chat": { … Chat … },
  "date": 1790000000,
  "text": "Привет",
  "attachment": { "type": "photo", "file_id": "…", "file_name": "фото", "width": 800, "height": 600 },
  "reply_to_message": { … Message … },
  "forward_from": { "username": "anna" },
  "media_group_id": "…",
  "reply_markup": { "inline_keyboard": [[ … ]] }
}
```

Поля кроме `message_id`, `from`, `chat`, `date` есть не всегда. `attachment.type` — `photo`, `video`,
`video_note` («кружок»), `voice`. Текст сообщения — Markdown: `**жирный**`, `_курсив_`, `` `код` ``,
блоки кода, списки, ссылки — приложение показывает форматирование.

### Кнопки — InlineKeyboard

`reply_markup` — объект `{"inline_keyboard": [[кнопка, кнопка], [кнопка]]}` (массив строк).
Кнопка — `{"text": "…", "callback_data": "…"}` или `{"text": "…", "url": "https://…"}`.

## Методы

Параметры со знаком `*` обязательны.

### Основные

| Метод | Параметры | Результат |
|---|---|---|
| `getMe` | — | профиль бота (`User` + `description`, `can_join_groups`, `can_read_all_group_messages`) |
| `getUpdates` | `offset`, `limit`, `timeout`, `allowed_updates` | массив `Update` |
| `setWebhook` | `url*`, `secret_token`, `drop_pending_updates` | `true` |
| `deleteWebhook` | `drop_pending_updates` | `true` |
| `getWebhookInfo` | — | `{url, pending_update_count, last_error_date?, last_error_message?}` |

### Отправка

| Метод | Параметры | Результат |
|---|---|---|
| `sendMessage` | `chat_id*`, `text*` (до 4096 знаков), `reply_to_message_id`, `reply_markup` | `Message` |
| `sendPhoto` | `chat_id*`, `photo*`, `caption`, `width`, `height`, `reply_markup`, `reply_to_message_id` | `Message` |
| `sendVideo` | `chat_id*`, `video*`, `caption`, `width`, `height`, … | `Message` |
| `sendVideoNote` | `chat_id*`, `video_note*` (квадратное видео — «кружок») | `Message` |
| `sendVoice` | `chat_id*`, `voice*`, `caption` | `Message` |
| `sendChatAction` | `chat_id*`, `action` (`typing`, `record_voice`, `record_video_note`) | `true` — статус «печатает…» на 5 секунд |

`chat_id` — `chat.id` из события. Для публичного канала можно передать `@логин`.
Файл (`photo`, `video`, …) — это `data:`-URL, ссылка `http(s)://` на публичный файл (сервер скачает
её сам) или файл в `multipart/form-data`. Размер: фото и голосовые — до 1,5 МБ, видео — около 4 МБ
(лимит 6 000 000 знаков в data-URL); SVG не принимается.

**Бот не может написать первым**: пока человек не отправил боту ни одного сообщения (обычно это
`/start`), `sendMessage` в личку отвечает `403`. Если человек заблокировал бота — тоже `403`.

### Правка и удаление

| Метод | Параметры | Результат |
|---|---|---|
| `editMessageText` | `chat_id*`, `message_id*`, `text*`, `reply_markup` | `Message`. Без `reply_markup` кнопки остаются, `{"inline_keyboard":[]}` — убрать. Метка «изменено» не ставится |
| `editMessageReplyMarkup` | `chat_id*`, `message_id*`, `reply_markup` | `Message` |
| `deleteMessage` | `chat_id*`, `message_id*` | `true` |

Бот правит и удаляет только **свои** сообщения.

### Кнопки

| Метод | Параметры | Результат |
|---|---|---|
| `answerCallbackQuery` | `callback_query_id*`, `text` (до 200 знаков), `show_alert`, `url` | `true` |

### Настройки бота

| Метод | Параметры | Результат |
|---|---|---|
| `setMyCommands` | `commands*` — массив `{command, description}` (до 100) | `true` |
| `getMyCommands` | — | массив команд |
| `deleteMyCommands` | — | `true` |
| `setMyName` | `name*` (до 40 знаков) | `true` |
| `setMyDescription` | `description` (до 512 знаков) | `true` |
| `getMyDescription` | — | `{description}` |

Имя команды — латиница, цифры и `_`, начинается с буквы, до 32 знаков; описание — 1–256 знаков.
Список команд человек видит подсказкой при вводе «/».

### Чаты и файлы

| Метод | Параметры | Результат |
|---|---|---|
| `getChat` | `chat_id*` | `Chat` + `members_count` |
| `getChatMember` | `chat_id*`, `user_id*` | `{user, status}` — `member`, `administrator` или `left` |
| `leaveChat` | `chat_id*` | `true` — бот выходит из группы |
| `getFile` | `file_id*` (из `attachment.file_id`) | `{file_id, file_size, file_path}` |

Скачать файл: `GET {{BASE_URL}}/file/bot<ТОКЕН>/<file_path>`.

## Кнопки под сообщением

Бот прикладывает к сообщению кнопки через `reply_markup`:

```json
{
  "chat_id": "…",
  "text": "Что сделать с заявкой?",
  "reply_markup": {
    "inline_keyboard": [
      [{ "text": "✅ Принять", "callback_data": "accept:42" }, { "text": "❌ Отклонить", "callback_data": "reject:42" }],
      [{ "text": "Открыть в ЕИС", "url": "https://zakupki.gov.ru" }]
    ]
  }
}
```

- `callback_data` — до 64 байт; нажатие присылает боту событие `callback_query`:
  `{ id, from, message, data }`. Ответьте `answerCallbackQuery` (это короткая подсказка человеку;
  приложение ждёт ответа до 3,5 секунд), затем при необходимости поправьте сообщение
  `editMessageText`.
- `url` — приложение просто открывает ссылку (только `http://` и `https://`).
- Ограничения: до 8 строк и до 8 кнопок в строке, всего до 50; текст кнопки — до 64 знаков.
- Приложения старых версий кнопок не показывают — для важных действий дублируйте их командами.

## Группы, каналы, приватность

**Группы.** Бота добавляют в группу так же, как человека (по логину); он получает событие
`my_chat_member`. В группе действует **режим приватности** (по умолчанию включён): бот получает
только

- команды: `/cmd` и `/cmd@логин_бота` (команда с адресом другого бота — не ему);
- сообщения с упоминанием `@логин_бота`;
- ответы на свои сообщения.

Так бот не читает всю переписку, и участники это видят. `/setprivacy` у BotFather выключает режим —
тогда бот получает все сообщения группы. Боты не видят сообщений других ботов. В группе бот отвечает,
как обычный участник, но админом сам не становится — назначает его админ группы.

**Каналы.** Владелец канала может добавить бота подписчиком (`invite`) и сделать админом с правом
публикации: тогда `sendMessage` с `chat_id` канала публикует пост от имени канала. Событий из каналов
боты пока не получают.

**Личные чаты.** Бот получает все сообщения. Первым бот писать не может (см. выше).

## Файлы

Человек прислал боту фото, видео или голосовое — в `message.attachment` есть `file_id`. Получите путь
методом `getFile` и скачайте файл:

```bash
curl "$BASE_URL/bot$TOKEN/getFile?file_id=<file_id>"
# {"ok":true,"result":{"file_id":"…","file_size":12345,"file_path":"files/…"}}
curl -o photo.jpg "$BASE_URL/file/bot$TOKEN/files/<file_id>"
```

Боты видят файлы только из чатов, в которых состоят.

## Примеры кода

### Эхо-бот с кнопкой (Node.js 18+, без зависимостей)

```js
const BASE = process.env.BASE_URL;     // адрес сервера
const TOKEN = process.env.BOT_TOKEN;   // токен от BotFather

async function api(method, params = {}) {
  const res = await fetch(`${BASE}/bot${TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(`${method}: ${data.description}`);
  return data.result;
}

let offset;
for (;;) {
  const updates = await api("getUpdates", { offset, timeout: 25 }).catch((e) => (console.error(e.message), []));
  for (const update of updates) {
    offset = update.update_id + 1;

    if (update.message?.text === "/start") {
      await api("sendMessage", {
        chat_id: update.message.chat.id,
        text: "Привет! Нажмите кнопку:",
        reply_markup: { inline_keyboard: [[{ text: "Нажми меня", callback_data: "hello" }]] },
      });
    } else if (update.message?.text) {
      await api("sendMessage", { chat_id: update.message.chat.id, text: `Вы написали: ${update.message.text}` });
    }

    if (update.callback_query?.data === "hello") {
      const q = update.callback_query;
      await api("answerCallbackQuery", { callback_query_id: q.id, text: "Нажато!" });
      await api("editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id, text: "Кнопка нажата ✅" });
    }
  }
}
```

### Python (стандартная библиотека)

```python
import json, os, urllib.request

BASE, TOKEN = os.environ["BASE_URL"], os.environ["BOT_TOKEN"]

def api(method, **params):
    req = urllib.request.Request(
        f"{BASE}/bot{TOKEN}/{method}",
        data=json.dumps(params).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.load(resp)["result"]

offset = None
while True:
    for update in api("getUpdates", offset=offset, timeout=25):
        offset = update["update_id"] + 1
        message = update.get("message")
        if message and message.get("text"):
            api("sendMessage", chat_id=message["chat"]["id"], text=message["text"][::-1])
```

### Вебхук (Node.js, Express-подобный сервер)

```js
import http from "node:http";

const SECRET = "мой-секрет"; // тот же, что в setWebhook

http.createServer((req, res) => {
  if (req.headers["x-kilin-bot-api-secret-token"] !== SECRET) {
    res.writeHead(403).end();
    return;
  }
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", async () => {
    res.writeHead(200).end();               // отвечаем сразу, обрабатываем после
    const update = JSON.parse(body);
    // …обработка, ответы через sendMessage
  });
}).listen(8080);
```

## Ограничения и безопасность

- **Токен — секрет.** Не кладите его в репозиторий и в клиентский код. Утёк — `/revoke` у BotFather.
- В базе Kilin хранится только хэш токена: показать токен повторно мы не можем.
- Бот не может войти в приложение и вызвать обычный API (`/api/*`) — только Bot API.
- Сообщение бота — до 4096 знаков (пост канала — до 10 000).
- Бот не пишет первым, не пишет тем, кто его заблокировал, и не слышит других ботов.
- Люди могут пожаловаться на бота и заблокировать его — как на любого пользователя.
- Не рассылайте нежелательные сообщения: спам — повод удалить бота.

## Отличия от Telegram Bot API

Если вы знаете Telegram Bot API, почти всё знакомо. Что иначе:

- Идентификаторы — строки, а не числа.
- Вложение сообщения — одно поле `attachment` с `type`, а не отдельные `photo`/`video`/`voice`.
- Форматирование — Markdown в самом тексте, `parse_mode` не нужен и игнорируется.
- Нет инлайн-режима (`@бот запрос`), оплаты, стикеров, опросов, `getChatAdministrators`,
  клавиатур ответа (`reply_keyboard`) и событий из каналов — пока.
- Текст ошибок — по-русски.
- Токен показывается один раз.
