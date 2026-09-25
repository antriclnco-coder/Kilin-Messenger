# План переноса Kilin Messenger на Swift (iOS, Liquid Glass)

Составлен 25.09.2026 по официальной документации Apple (HIG, SwiftUI
updates, PushKit, UserNotifications, App Review Guidelines) и обзорам
WWDC26. Источники — в конце документа.

## 1. Исходные условия

**Что есть сейчас.** Веб-мессенджер на Next.js 16: личные чаты, группы,
«Избранное», чат поддержки, фото/видео, голосовые, реакции, ответы,
пересылка, редактирование, аудиозвонки (WebRTC), Web Push. Сервер —
22 API-маршрута в `src/app/api/*`; вход по Bearer-токену для нативного
клиента уже поддержан (`src/lib/auth.ts`, поле `session` в ответе входа).

**Что сейчас на стороне Apple (сентябрь 2026):**

| Факт | Что это значит для нас |
|---|---|
| Xcode 27 вышел 14.09.2026, Swift 6.4, SDK iOS 27; работает только на Mac с Apple silicon и macOS Tahoe 26.6+ | Нужен Mac на M-чипе |
| С 28.04.2026 в App Store принимают только сборки из Xcode 26+ (SDK iOS 26) | Старые SDK не вариант |
| В SDK iOS 27 ключ `UIDesignRequiresCompatibility` игнорируется — Liquid Glass обязателен | Дизайн сразу делаем под Liquid Glass |
| iOS 26 стоит на 79% iPhone (июнь 2026) | Минимальная версия приложения — **iOS 26** |
| Новые Xcode-проекты: Swift 6 strict concurrency, по умолчанию `@MainActor` | Архитектура: UI на MainActor, сеть/база — явно в фоне |
| Оплата Apple Developer ($99/год) российскими картами не проходит | Нужна зарубежная/виртуальная карта или юрлицо-посредник |

**Решение по версиям:** собираем в Xcode 27, `Deployment Target = iOS 26.0`.
API из iOS 27 (перетаскивание, свайпы в стеках, кэш `AsyncImage`,
overflow-меню тулбара) — за `if #available(iOS 27, *)`.

## 2. Принципы Liquid Glass для мессенджера

Из HIG «Materials» и «Adopting Liquid Glass»:

1. **Стекло — только навигационный слой.** Таб-бар, навбар, тулбары,
   плавающие кнопки, панель ввода, листы. Лента сообщений, пузыри,
   список чатов — это контент, стекла там нет («Don’t use Liquid Glass
   in the content layer»).
2. **Стандартные компоненты вместо своих.** `TabView`, `NavigationStack`,
   `.toolbar`, `.sheet`, `Menu`, `.searchable` получают стекло сами
   при сборке с новым SDK. Свои фоны у баров убираем — они ломают
   эффект и scroll edge effect.
3. **Стекло не кладём на стекло.** Несколько стеклянных элементов рядом —
   в одном `GlassEffectContainer`, это и производительность.
4. **`.regular` — по умолчанию, `.clear` — только поверх фото/видео**
   (просмотрщик медиа, экран звонка), с затемнением 35% при светлом фоне.
5. **Тинт — только со смыслом** (главное действие: «Отправить»,
   «Принять звонок»), не для украшения.
6. **Доступность — системная.** «Понижение прозрачности», «Увеличение
   контраста», «Уменьшение движения» и ползунок вида стекла в настройках
   iOS 27 отрабатываются автоматически; свою прозрачность не хардкодим.
7. **Иконка** — слоями в Icon Composer (светлая, тёмная, прозрачная,
   тонированная версии).

### Где что стоит в Kilin

| Экран / элемент | Реализация |
|---|---|
| Нижняя навигация: Чаты, Звонки, Настройки + Поиск | `TabView` с `Tab(role: .search)`, `.tabBarMinimizeBehavior(.onScrollDown)` |
| Идущий звонок поверх всего | `.tabViewBottomAccessory { ActiveCallBar() }` — как «Сейчас играет» в Музыке |
| Шапка чата (аватар, имя, «печатает…», кнопка звонка) | `.toolbar` + `ToolbarSpacer`; в iOS 27 — `visibilityPriority`, `ToolbarOverflowMenu` для «Без звука», «Очистить» |
| Панель ввода (скрепка, поле, микрофон/отправить) | `GlassEffectContainer` + `.glassEffect(.regular.interactive())`; кнопка «Отправить» — `.buttonStyle(.glassProminent)`; морфинг микрофон ↔ отправить через `glassEffectID` |
| Кнопка «вниз к новым» с бейджем | плавающая `.glassEffect(.regular.interactive(), in: .circle)` |
| Пузыри сообщений | **не стекло**: обычные фигуры с цветом, стандартные материалы при необходимости |
| Реакции / контекстное меню сообщения | системный `.contextMenu` (стекло сам) + ряд эмодзи в `GlassEffectContainer` |
| Профиль, настройки, инфо о группе | `.sheet` с `.presentationDetents([.medium, .large])`, `Form` со стилем `.grouped` |
| Просмотр фото/видео | контент на весь экран, контролы `.glassEffect(.clear)` |
| Экран звонка | CallKit (системный экран) + свой экран в приложении с `.clear` стеклом над аватаром |

## 3. Стек технологий

| Задача | Технология |
|---|---|
| Язык, UI | Swift 6.4, SwiftUI, Observation (`@Observable`), `@State` (в Xcode 27 — макрос) |
| Навигация | `TabView` + `NavigationStack` (iPad — `sidebarAdaptable`, `NavigationSplitView`) |
| Сеть | `URLSession` async/await, `Codable`; живые обновления — `URLSessionWebSocketTask` |
| Локальный кэш, офлайн | SwiftData (чаты, сообщения, черновики, очередь неотправленных) |
| Токен сессии | Keychain (Security framework) |
| Markdown в сообщениях | `AttributedString(markdown:)`; ввод — `TextEditor` с `AttributedString` (iOS 26) |
| Картинки | `AsyncImage` + кэш `asyncImageURLSession` (iOS 27) или свой кэш на `URLCache` для iOS 26 |
| Фото/видео | `PhotosPicker`, `AVKit` (`VideoPlayer`), сжатие через `AVAssetExportSession` |
| Голосовые | `AVAudioRecorder` / `AVAudioEngine`, AAC `.m4a`; волна — `AVAudioPCMBuffer` |
| Push | APNs (токен-ключ `.p8`), Notification Service Extension, communication notifications (`INSendMessageIntent`) — аватар отправителя в уведомлении |
| Звонки | WebRTC (`stasel/WebRTC` через SPM) + CallKit + PushKit (VoIP push) |
| Тесты | Swift Testing, XCUITest; превью — `#Preview` |
| Сборка/выкладка | Xcode Cloud или fastlane, TestFlight |

Сторонних зависимостей минимум: только WebRTC.

## 4. Сопоставление веб → iOS

| Веб (сейчас) | iOS |
|---|---|
| `src/app/auth-form.tsx`, `onboarding/*` | `AuthView`, `OnboardingFlow`, `UsernameForm` |
| `src/app/chat/chat-client.tsx` (3283 строки) | разбить: `ChatListView`, `ChatView`, `MessageRow`, `ComposerBar`, `ChatStore` |
| `src/app/chat/user-search.tsx` | вкладка поиска (`Tab(role: .search)` + `.searchable`) |
| `src/app/chat/markdown.tsx` | `AttributedString(markdown:)` |
| `components/profile-popup`, `profile-view` | `ProfileSheet` |
| `components/group-info` | `GroupInfoView` |
| `components/avatar`, `avatar-editor`, `lib/palette.ts` | `AvatarView`, `AvatarEditor` (эмодзи, цвет, градиент — та же палитра) |
| `components/voice-message` | `VoiceRecorder`, `VoicePlayerView` |
| `components/call-overlay`, `lib/call-client.ts` | `CallManager` (CallKit) + `WebRTCClient` + `CallView` |
| `components/ios-notification` | не нужен — системные баннеры |
| `components/add-to-home`, `public/sw.js`, `manifest.ts` | не нужны |
| `components/icons.tsx` | SF Symbols (+ свои символы в Asset Catalog, где нет аналога) |
| `components/illustrations.tsx` | `ContentUnavailableView` + свои картинки |
| `lib/push-client.ts` (Web Push) | `UNUserNotificationCenter` + APNs |
| `components/verified.tsx` | символ `checkmark.seal.fill` |

## 5. Этапы

### Этап 0. Сервер (2–3 недели) — без него iOS-приложение не сделать

1. **Описание API** (`docs/api.md` или OpenAPI): все 22 маршрута,
   форматы запросов/ответов, коды ошибок. По нему пишем Swift-модели.
2. **APNs:** хранить device token'ы (обычные и VoIP) рядом с Web Push
   подписками; маршрут `POST /api/push/apns`; отправка через HTTP/2 на
   `api.push.apple.com` с JWT по ключу `.p8`. В payload — `mutable-content: 1`,
   `thread-id` = id чата.
3. **VoIP push для звонков:** при входящем звонке — push типа `voip`,
   `apns-expiration: 0`, в payload id звонка и имя звонящего.
4. **Живые обновления:** WebSocket/SSE вместо опроса раз в 2–3 сек
   (Vercel постоянные соединения не держит → отдельный сервис или
   Ably/Pusher). Пока его нет, iOS-клиент опрашивает сервер только
   на открытом экране.
5. **Медиа отдельно от базы:** загрузка файла → ссылка (S3/R2), без
   base64 в JSON. Эскизы (thumbnail) для ленты.
6. **Требования App Store:**
   - удаление аккаунта (`DELETE /api/profile`) — правило 5.1.1(v);
   - жалоба на сообщение/пользователя и блокировка — правило 1.2;
   - контакты поддержки в приложении — чат поддержки уже есть.
7. **База:** уйти от «одного JSON на всех» к PostgreSQL — желательно
   до публикации, иначе при росте начнутся конфликты записи.

### Этап 1. Каркас и вход (2 недели)

- Проект Xcode 27, iOS 26+, SwiftUI App, Swift 6 strict concurrency.
- Модули (Swift packages внутри проекта): `KilinAPI` (сеть + модели),
  `KilinStore` (SwiftData), `KilinUI` (общие вью, палитра), приложение.
- Вход/регистрация/выбор username; токен в Keychain.
- `TabView`: Чаты, Звонки, Настройки, Поиск (`role: .search`).
- Иконка в Icon Composer.

### Этап 2. Чаты (3–4 недели)

- Список чатов: `List`, непрочитанные, «печатает…», свайпы (без звука,
  удалить, закрепить), `.searchable`.
- Экран чата: `ScrollView` + `LazyVStack` с перевёрнутой прокруткой
  (`.defaultScrollAnchor(.bottom)`), группировка по дням, пузыри,
  статусы прочтения, markdown.
- Панель ввода со стеклом (см. раздел 2), ответ на сообщение,
  редактирование, удаление, пересылка, реакции.
- Группы и «Избранное», инфо о группе, админы.
- Офлайн: кэш в SwiftData, очередь неотправленных, повторная отправка.

### Этап 3. Медиа и голосовые (2 недели)

- `PhotosPicker`, камера, сжатие, прогресс загрузки.
- Просмотр фото/видео на весь экран, жесты, `.clear` стекло.
- Запись голосовых (удержание кнопки, свайп для отмены), плеер с волной,
  фоновое воспроизведение (`AVAudioSession`).

### Этап 4. Уведомления (1–2 недели)

- Запрос разрешения после онбординга, регистрация токена.
- Notification Service Extension: расшифровка/подстановка имени,
  communication notifications с аватаром.
- Действия прямо из уведомления: «Ответить», «Прочитано».
- Бейдж на иконке, группировка по чату (`threadIdentifier`).

### Этап 5. Звонки (3–4 недели) — самый сложный

- `stasel/WebRTC` через SPM; ICE/TURN из текущего `/api/calls/ice-servers`.
- CallKit: `CXProvider` + `CXCallController`; входящий — системный
  экран даже на заблокированном телефоне; история в «Недавних».
- PushKit: на каждый VoIP push **обязательно** вызвать
  `reportNewIncomingCall`, иначе iOS перестанет доставлять push.
- Ответ до установления соединения — не выполнять `CXAnswerCallAction`,
  пока WebRTC не подключился.
- Сигналинг звонка — через WebSocket из этапа 0.
- Переключение динамик/наушники, AirPods, Bluetooth, смена сети.

### Этап 6. Полировка и публикация (2–3 недели)

- Проверка с «Понижением прозрачности», «Увеличением контраста»,
  VoiceOver, крупным шрифтом (Dynamic Type), тёмной темой.
- Производительность на iPhone трёхлетней давности (Instruments).
- iPad: `sidebarAdaptable`, `NavigationSplitView`.
- Privacy manifest, анкета конфиденциальности, возрастной рейтинг
  по новой анкете (с 31.01.2026).
- TestFlight → App Store.

**Итого:** 3,5–5 месяцев силами одного iOS-разработчика; с двумя
(сервер + клиент параллельно) — 2,5–3 месяца.

## 6. Что понадобится

- Mac на Apple silicon с macOS Tahoe 26.6+ и Xcode 27.
- iPhone на iOS 26/27 для звонков и push (в симуляторе не проверить).
- Apple Developer Program, $99/год: зарубежная или виртуальная карта.
- Ключ APNs (`.p8`), Bundle ID, возможности: Push Notifications,
  Background Modes (VoIP, Audio), Communication Notifications.

## 7. Риски

| Риск | Что делаем |
|---|---|
| Звонки не будят телефон | PushKit + CallKit строго по документации; тесты на реальном устройстве |
| Батарея садится от опроса | WebSocket на этапе 0; в фоне — только push |
| Отказ в App Store по 1.2 / 5.1.1(v) | жалобы, блокировка, удаление аккаунта — до первой отправки |
| Перегруженный Liquid Glass, плохая читаемость | стекло только на навигации; проверка с настройками доступности |
| Оплата аккаунта разработчика из РФ | решить заранее, до этапа 4 (без аккаунта нет push) |
| JSON-база не выдержит роста | переезд на PostgreSQL на этапе 0 |

## Источники

- [Apple HIG — Materials (Liquid Glass)](https://developer.apple.com/design/human-interface-guidelines/materials)
- [Adopting Liquid Glass](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)
- [SwiftUI updates (июнь 2025, июнь и сентябрь 2026)](https://developer.apple.com/documentation/updates/swiftui)
- [glassEffect(_:in:)](https://developer.apple.com/documentation/swiftui/view/glasseffect(_:in:)), [GlassEffectContainer](https://developer.apple.com/documentation/swiftui/glasseffectcontainer/)
- [Responding to VoIP Notifications from PushKit](https://developer.apple.com/documentation/pushkit/responding-to-voip-notifications-from-pushkit)
- [Implementing communication notifications](https://developer.apple.com/documentation/usernotifications/implementing-communication-notifications)
- [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
- [Upcoming App Store requirements](https://developer.apple.com/news/upcoming-requirements/)
- [LiquidGlassReference (сводка API)](https://github.com/conorluddy/LiquidGlassReference)
- [stasel/WebRTC](https://github.com/stasel/WebRTC)
- [Swift 6.2 approachable concurrency — Donny Wals](https://www.donnywals.com/setting-default-actor-isolation-in-xcode-26/)
- [Xcode 27 release — Blake Crosley](https://blakecrosley.com/blog/xcode-27-release)
- [iOS 26 adoption — MacRumors](https://www.macrumors.com/2026/06/09/ios-26-adoption-stats-wwdc/)
- [Liquid Glass opt-out ignored in iOS 27 SDK — обзор](https://byteiota.com/ios-27-makes-liquid-glass-mandatory-act-before-april-2027/)
- [Оплата Apple Developer из России](https://daniilfranks.ru/en/blog/how-i-paid-apple-developer-subscription/)
