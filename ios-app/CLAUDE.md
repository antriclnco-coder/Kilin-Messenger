# iOS-клиент Kilin — памятка для работы

Читается автоматически при работе в `ios-app/`. Инструкция по запуску —
`README.md` рядом, исходное ТЗ — `../docs/ios-claude-code-prompt.md`,
план — `../docs/ios-migration-plan.md`, каталог скиллов — `../docs/ios-skills.md`.

## Стек

- Swift + SwiftUI, Observation (`@Observable` сторы, `@MainActor`),
  без сторонних архитектурных библиотек.
- Deployment Target iOS 26.0, сборка Xcode 26/27. iPhone + iPad.
- Liquid Glass — только навигационный слой (таб-бар, тулбары, панель ввода,
  плавающие кнопки, листы, экран звонка). Лента, пузыри, список чатов — без стекла.
- Звонки: CallKit + PushKit + WebRTC (`stasel/WebRTC` ≥ 153, единственная
  зависимость, SPM).
- Push: APNs (alert + VoIP), Notification Service Extension с communication
  notifications (`INSendMessageIntent`).
- Apple Intelligence: `FoundationModels` — быстрые ответы (`Intelligence/SmartReplies.swift`).
- Кэш: JSON-файлы в App Group (`Stores/LocalCache.swift`), не SwiftData.
- Тесты: Swift Testing (`KilinTests`), `@Suite`/`@Test`/`#expect`.
- Сервер: Next.js 16 в корне репозитория (`src/app/api/*`), веб-клиента больше нет; развёртывание — `../deploy/`.

## Карта кода

| Где | Что |
|---|---|
| `Kilin/App/AppModel.swift` | сессия (`Phase`), навигация (`MainTab`, `ChatRoute`), блокировки, deep link `kilin://chat/<id>` |
| `Shared/Keychain.swift`, `Kilin/Features/Settings/AccountsSection.swift` | несколько аккаунтов (не больше `SavedAccount.limit` = 2): `Keychain.sessionToken` — всегда активный, список — `Keychain.savedAccounts` (фото — в UserDefaults). Переключение в `AppModel.switchAccount`: токен проверяется заранее (`myProfile(token:)` без разлогина), затем кэш, очередь и push прежнего аккаунта сбрасываются. Выход/истёкшая сессия открывают оставшийся аккаунт |
| `Kilin/Features/Settings/DevicesView.swift`, `Shared/DeviceInfo.swift` | «Устройства» (активные сеансы): `GET/DELETE /api/auth/sessions`. Модель, система и версия уходят заголовками `X-Kilin-*` с каждым запросом (`APIClient.authorizedRequest`); значения — только ASCII |
| `Kilin/App/PushManager.swift` | APNs-токены, категории `MESSAGE`/`CALL`, действия «Ответить»/«Прочитано», `PKPushRegistry` |
| `Kilin/Calls/CallManager.swift` | конечный автомат звонка, `CXProvider`/`CXCallController`, опрос `/api/calls`, ICE restart по `NWPathMonitor`, история |
| `Kilin/Calls/WebRTCClient.swift` | `RTCPeerConnection` на своей `DispatchQueue`, non-trickle → trickle |
| `Kilin/Stores/ChatStore.swift` | открытый чат: обновление по сигналу потока (опрос 20 с, без потока — 2 с), отправка через `Outbox` (`pending`), реакции, «печатает», закрепы, отложенные, поиск, расшифровка. Устаревшие ответы опроса отбрасываются (`refreshGeneration`, `mutationsInFlight`), лента по дням считается в сторе (`sections`, один пересчёт на обновление — `batch`). Сигналы потока склеиваются (`requestRefresh`), черновик пишется на диск с паузой. Прокрутку к низу держит `defaultScrollAnchor(.bottom, for: .sizeChanges)` — не добавлять поверх анимированный `scrollTo` и анимации с отскоком у панели ввода (от них лента тряслась) |
| `Kilin/Features/Chat/ChatTimeline.swift` | группировка ленты по дням и сериям; стабильный id строки (локальный id своего сообщения остаётся после подтверждения сервером) |
| `Kilin/Features/Chat/SwipeToReplyGesture.swift` | свайп «ответить» на UIKit-распознавателе — не конфликтует с прокруткой ленты |
| `Kilin/Stores/ChatListStore.swift` | список чатов, папки, закреплённые чаты, снимок для виджета; обновление по сигналу потока, опрос 30 с (без потока — 3 с) |
| `Kilin/Stores/AssistantStream.swift`, `Kilin/Features/Chat/AssistantViews.swift` | чат с ИИ-ассистентом Kilin (бывшая «Поддержка», логин `support`, `KilinAssistant` в `Shared/Models.swift`): поток хода ответа `GET /api/chats/<id>/assistant` (SSE, текст копится и отрисовывается ~16 раз в секунду), живой пузырь, ошибка с «Повторить», приветствие с подсказками, согласие на передачу переписки ИИ (App Store 5.1.2(i)). Стоп — кнопка вместо микрофона (`ComposerView`), «Ответить заново» и «Очистить переписку» — `ChatStore`. Голосовые для Kilin расшифровываются сразу после отправки. Нейросеть вызывает сервер (`src/lib/assistant*.ts`), ключа в приложении нет |
| `Kilin/Design/MarkdownParser.swift` | разбор Markdown по блокам: заголовки, списки (вложенные, чек-листы), цитаты, код (незакрытый — до конца, для потока), таблицы GFM, разделители. Отрисовка — `MarkdownText` (строчная разметка — `AttributedString(markdown:)`), превью без разметки — `MarkdownText.plain` |
| `Kilin/Stores/RealtimeClient.swift` | поток `/api/events` (SSE): сигнал `.kilinRealtimeChange`, переподключение с паузой |
| `Kilin/Stores/Outbox.swift` | очередь неотправленных на диске: переживает перезапуск, досылает по сети/сигналу, `clientId` против дублей |
| `Kilin/Features/Chat/ChatExtras.swift` | плашка закреплённых, поиск по чату, выбор времени и список отложенных |
| `Kilin/Features/Chat/AttachmentSheet.swift` | лист «+» в чате: сетка фото/видео из медиатеки, альбомы, камера первой плиткой (живое превью — `CameraPreview.swift`, только если доступ к камере уже дан), выбор до 10 с номерами (несколько — уходят альбомом), долгое нажатие — крупный предпросмотр, подпись = черновик чата. Выбор (`AttachmentAction`) выполняет `ComposerView` после закрытия листа: «Файлы» и системная медиатека открываются уже без листа |
| `Kilin/Features/Chat/AlbumGrid.swift` | альбом в пузыре: раскладка рядов `AlbumLayout` (как `albumRows` в вебе), плитки. Склейку сообщений с одним `albumId` делает `ChatTimeline` (`TimelineRow.album`), листание в просмотре — `MediaPager` в `MediaViewer.swift` |
| `Kilin/Media/PhotoLibrary.swift` | PhotoKit: доступ (полный / «только выбранные» / нет), альбомы, миниатюры потоком (черновая → чёткая), оригиналы для отправки с докачкой из iCloud |
| `Kilin/Intelligence/Transcriber.swift` | расшифровка голосовых (`SFSpeechRecognizer`, на устройстве, если язык поддерживается) |
| `KilinWidget/` | виджет «Чаты Kilin» (WidgetKit): читает `WidgetSnapshot` из группы приложений |
| `KilinShare/` | «Поделиться → Kilin»: текст, ссылка, фото; отправляет сам, токен — из общей группы Keychain |
| `Kilin/Stores/MediaStore.swift`, `LocalCache.swift` | медиа с Bearer на диск, кэш/черновики. Размер фото/видео (`width`/`height`) клиент шлёт с файлом, сервер отдаёт в `attachment` — рамка в ленте сразу нужной пропорции; для старых сообщений пропорции запоминает `MediaAspect` |
| `Kilin/Media/*` | сжатие фото/видео под лимиты data-URL, запись голосовых |
| `Kilin/Features/*` | экраны; самые крупные — `ChatView`, `MessageRow`, `ComposerView` |
| `Kilin/Design/*` | `AvatarView`, `Glass.swift`, `MarkdownText`, форматтеры |
| `Kilin/Design/TabIcons.swift` | иконки вкладок, нарисованные кодом (сетка 24×24): контур/заливка и кадры анимации выбора. Системный таб-бар не проигрывает `symbolEffect`, поэтому `MainTabView` меняет кадры сам (60 к/с, по времени). Аватарка «Профиля» — `TabAvatar.popFrames` |
| `Kilin/Design/Theme.swift` | оформление: светлая/тёмная (`AppearanceMode`), темы чата (`ChatTheme`, готовые — `presets`), `ThemeStore` в окружении (UserDefaults), обои `ChatWallpaper`. Экраны — `Features/Settings/AppearanceView`, `ThemeEditorView`. Акцент — через `.tint` в `RootView`: вместо `Color.accentColor` писать `.tint` или `themes.current.accentColor` |
| `Shared/*` | модели, `APIClient`, Keychain, `AppConfig` — общие с расширением |
| `KilinNotificationService/` | NSE: аватар отправителя в уведомлении |
| `Config/` | `Kilin.xcconfig` (адрес сервера, Bundle ID), Info.plist, entitlements (платные и `-Free`) |

Проект использует синхронизируемые папки (`PBXFileSystemSynchronizedRootGroup`):
новый `.swift`-файл в `Kilin/`, `Shared/`, `KilinTests/` подхватывается сам —
`project.pbxproj` для этого править не нужно.

## Правила

1. **Не выдумывать API.** Сомнение в сигнатуре — проверить по документации
   Apple (`https://developer.apple.com/tutorials/data/documentation/<путь>.json`).
   Всё из iOS 27 — только за `if #available(iOS 27, *)` с фолбэком.
2. **Серверный контракт** — в `../docs/ios-claude-code-prompt.md`, раздел 2.
   Меняем сервер → правим `src/app/api/*` и Swift-модели в `Shared/Models.swift`
   в одном изменении. id чатов с `:` — всегда через `APIClient.segment`.
3. **Звонки:** на каждый VoIP-push — сразу `reportNewIncomingCall`, иначе iOS
   перестанет доставлять VoIP. Не выполнять `CXAnswerCallAction`, пока WebRTC
   не готов. Аудио — `RTCAudioSession.useManualAudio` + `didActivate/didDeactivate`.
4. **Стекло:** стандартные компоненты вместо своих; несколько стеклянных
   элементов — в одном `GlassEffectContainer`; `.clear` — только поверх
   медиа/экрана звонка; не задавать фоны барам.
5. **Локализация:** интерфейс на русском. Тексты ошибок сервера показываем как есть.
6. **Логи:** `os.Logger`; токены и тексты сообщений не логировать.
7. **Секреты** не коммитить: ключ APNs — только в переменных окружения сервера.

## Проверка изменений

В облачной сессии (Linux) **нет Xcode и Swift** — собрать и запустить
приложение нельзя. Поэтому:
- сверять каждое новое API с документацией Apple (см. правило 1);
- перечитывать дифф на ошибки Swift 6 concurrency и опечатки в типах;
- в ответе пользователю честно писать, что код не компилировался, и просить
  прислать текст ошибок Xcode.

На Mac: `xcodebuild -scheme Kilin -destination 'platform=iOS Simulator,name=<iPhone>' build`
и `... test` (⌘B / ⌘U в Xcode). Для запуска и отладки на симуляторе — скилл
`ios-debugger-agent` (нужен XcodeBuildMCP).

## Какой скилл когда (`.claude/skills/`)

| Задача | Скилл |
|---|---|
| Пишу/ревьюю SwiftUI-экран | `swiftui-pro` (краткий чек-лист), `swiftui-expert-skill` (подробный справочник) |
| Стекло, `glassEffect`, `GlassEffectContainer`, морфинг | `swiftui-liquid-glass` |
| Разбить большой экран (`ChatView`, `MessageRow`) | `swiftui-view-refactor` |
| Лента тормозит, лишние перерисовки | `swiftui-performance-audit` |
| `@MainActor`, `Sendable`, переход на Swift 6 | `swift-concurrency` |
| Тесты в `KilinTests` | `swift-testing-pro` |
| Звонки: CallKit, PushKit | `callkit` |
| APNs, NSE, действия уведомлений | `push-notifications` |
| Опросы в фоне, фоновые режимы | `background-execution` |
| Keychain, App Group, токен сессии | `swift-security-expert` |
| VoiceOver, Dynamic Type, Reduce Motion | `ios-accessibility` |
| Логи, `Logger`, MetricKit | `observability` |
| Перед отправкой в App Store | `appstore-review` |
| Полный аудит кодовой базы | `ios-code-audit` |
| Сборка и отладка на симуляторе (только Mac) | `ios-debugger-agent` |

## Что известно и ещё не сделано

- `SWIFT_VERSION = 5.0` во всех таргетах, хотя ТЗ требует Swift 6 + strict
  concurrency + default MainActor isolation. `@unchecked Sendable` помечены
  `APIClient`, `MediaStore`, `WebRTCClient`, `CameraPreviewSession`
  (`CameraPreview.swift`) и `ResumeOnce` (`Transcriber.swift`) — при переходе на Swift 6
  разобрать по скиллу `swift-concurrency`.
- Расширения `KilinWidget` и `KilinShare` добавлены в `project.pbxproj`
  вручную (как и NSE, права — `$(KILIN_NSE_ENTITLEMENTS)`). С бесплатным
  Apple ID группы приложений нет: виджет будет пустым, «Поделиться» попросит
  войти.
- API из iOS 27 пока не используются (есть только `#available(iOS 26.1, *)`
  в `RootView`).
- Нет String Catalog (`Localizable.xcstrings`) и английской локализации.
- Синхронизация — поток SSE `/api/events` + редкий опрос. Пагинация ленты
  и медиа вне JSON — доработки сервера (см. план, этап 0).
- Код ещё не собирался компилятором Swift (см. `README.md`, раздел «Важно»).
