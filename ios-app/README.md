# Kilin для iOS

Нативный клиент Kilin Messenger: Swift + SwiftUI, дизайн Liquid Glass
(iOS 26/27), звонки через CallKit + WebRTC, push через APNs.
Сервер API — в корне репозитория, работает на `https://13-143-134-118.sslip.io`
(установка — `../deploy/README.md`).

## Что нужно

- Mac на Apple silicon (M1 и новее), macOS Tahoe 26.6+
- Xcode 27 (подойдёт и Xcode 26 — без функций iOS 27)
- Для запуска на iPhone — Apple ID; для push и звонков в фоне — платный
  Apple Developer Program

## Запуск за 5 минут

1. Откройте `ios-app/Kilin.xcodeproj` двойным щелчком.
2. Подождите, пока Xcode скачает пакет **WebRTC** (строка состояния
   вверху, 1–2 минуты при первом открытии).
3. Адрес сервера уже прописан в `Config/Kilin.xcconfig`
   (`KILIN_BASE_URL = https:/$()/13-143-134-118.sslip.io`, `/$()/` вместо
   `//` — особенность xcconfig). В приложении сервер не выбирается:
   сменить его можно только здесь, с новой сборкой.
4. Вверху выберите схему **Kilin** и любой симулятор iPhone →
   ⌘R. Приложение соберётся и откроется.

### На своём iPhone

1. Подключите iPhone кабелем, выберите его вверху вместо симулятора.
2. Kilin (синяя иконка проекта) → таргет **Kilin** → **Signing &
   Capabilities** → **Team**: выберите свой Apple ID. То же для таргета
   **KilinNotificationService**.
3. Если Xcode пишет, что Bundle ID занят, — поменяйте `KILIN_BUNDLE_ID`
   в `Config/Kilin.xcconfig` (например, `com.ivanov.kilin`).
4. **Бесплатный Apple ID** не даёт push-уведомления и группы
   приложений. В `Config/Kilin.xcconfig` замените:
   ```
   KILIN_APP_ENTITLEMENTS = Config/Kilin-Free.entitlements
   KILIN_NSE_ENTITLEMENTS = Config/KilinNotificationService-Free.entitlements
   ```
   Всё остальное (чаты, медиа, звонки при открытом приложении) работает.
5. ⌘R. На iPhone: Настройки → Основные → VPN и управление устройством →
   доверять разработчику.

### На iPad и Mac

iPad — та же сборка: выберите iPad вверху и ⌘R. На широком экране чаты
открываются в две колонки (список слева, переписка справа).

Mac на Apple silicon: вверху выберите **My Mac (Designed for iPad)** и ⌘R —
Kilin запустится окном, которое можно растягивать, с тем же
интерфейсом, что на iPad. В App Store Connect отметка «iPhone and iPad
Apps on Apple Silicon Macs» должна быть включена (по умолчанию так и есть).
Клавиши: ⌘N — новый чат, ⌘↩ — отправить.

## Push и звонки в фоне (платный аккаунт)

1. developer.apple.com → Certificates, IDs & Profiles → **Keys** → «+»
   → включите **Apple Push Notifications service (APNs)** → скачайте
   `.p8`, запишите **Key ID** и **Team ID**.
2. На сервере в `/opt/kilin/.env`:
   | Переменная | Значение |
   |---|---|
   | `APNS_KEY` | содержимое файла .p8 целиком |
   | `APNS_KEY_ID` | Key ID |
   | `APNS_TEAM_ID` | Team ID |
   | `APNS_BUNDLE_ID` | ваш Bundle ID (как в `KILIN_BUNDLE_ID`) |
3. Перезапустите API: `systemctl restart kilin-api`. Приложение само зарегистрирует токены:
   обычный — для сообщений, VoIP — для входящих звонков.

Сборки из Xcode получают sandbox-токены, из TestFlight/App Store —
production; сервер отправляет каждому в нужную среду.

## Что внутри

| Папка | Что там |
|---|---|
| `Kilin/App` | точка входа, `AppModel` (сессия, навигация), push и PushKit |
| `Kilin/Stores` | список чатов, открытый чат, кэш на диске, медиа |
| `Kilin/Calls` | `CallManager` (CallKit + сигналинг), `WebRTCClient` |
| `Kilin/Media` | сжатие фото/видео под лимиты сервера, запись голосовых |
| `Kilin/Features` | экраны: вход, чаты, чат, профиль, группы, звонки, поиск, настройки |
| `Kilin/Design` | аватарки, стеклянные кнопки, Markdown, форматирование |
| `Kilin/Intelligence` | быстрые ответы на Apple Intelligence (на устройстве) |
| `Shared` | модели, API-клиент, Keychain — общие с расширением уведомлений |
| `KilinNotificationService` | уведомления с аватаркой отправителя (communication notifications) |
| `KilinTests` | тесты (Swift Testing): ⌘U |
| `Config` | xcconfig, Info.plist, права (entitlements) |

### Liquid Glass

Стекло — только на навигационном слое, как требует Apple: таб-бар
(сворачивается при прокрутке), шапки, панель ввода (скрепка, поле и
кнопка «микрофон ↔ отправить» морфятся в одном `GlassEffectContainer`),
плавающая кнопка «вниз», листы, экран звонка. Лента и пузыри — без
стекла. Идущий звонок — плашкой над таб-баром (`tabViewBottomAccessory`),
поиск — отдельной вкладкой (`Tab(role: .search)`).

### Функции

Вход и регистрация, выбор имени, личные чаты и группы, «Избранное»,
поддержка, Markdown, ответы (кнопкой и свайпом), редактирование,
удаление, реакции (двойной тап — ❤️), пересылка, «печатает…», статусы
прочтения, фото/видео/камера, голосовые с ускорением, просмотр медиа с
зумом, черновики, работа из кэша без сети, повтор неотправленных,
профиль и редактор аватарки, управление группой, аудиозвонки с
системным экраном iPhone и выбором AirPods/динамика, история звонков,
push с ответом прямо из уведомления, блокировка, жалобы и удаление
аккаунта (обязательны для App Store).

## Важно

Проект собран без Mac: код проверен синтаксическим анализатором и
ревизией API по документации Apple, но **компилятор Swift его ещё не
видел**. Если при первой сборке Xcode покажет ошибки — пришлите их
текст, исправлю.
