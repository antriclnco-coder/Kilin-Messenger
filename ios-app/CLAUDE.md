# iOS-клиент Kilin — памятка для работы

Читается автоматически при работе в `ios-app/`. Инструкция по запуску —
`README.md` рядом, контракт API — `../docs/api.md`, каталог скиллов —
`../docs/ios-skills.md`, последний аудит — `../docs/audit-2026-09.md`.
Исходное ТЗ (`../docs/ios-claude-code-prompt.md`) и план
(`../docs/ios-migration-plan.md`) — исторические.

## Стек

- Swift + SwiftUI, Observation (`@Observable` сторы, `@MainActor`),
  без сторонних архитектурных библиотек.
- Deployment Target iOS 26.0, сборка Xcode 26/27. iPhone, iPad и Mac на
  Apple silicon («Designed for iPad», `SUPPORTS_MAC_DESIGNED_FOR_IPHONE_IPAD`):
  на Mac работает та же сборка с iPad-интерфейсом, окно меняет размер.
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
| `Kilin/Calls/CallManager.swift` | конечный автомат звонка, `CXProvider`/`CXCallController`, опрос `/api/calls` (раз в секунду и сразу по событию `call` потока), история. Надёжность: сторож (`watchdogTick`) — связь пропала → звонящий делает ICE restart (`reoffer`), принимающий просит о нём (`restart`); не соединилось за 30 с / не восстановилось за 40 с — конец с причиной; answer применяется только к своему последнему offer (`offerRev`); запросы с таймаутом 8 с и повтором; логины TURN берутся заранее. Датчик приближения — у уха гаснет экран |
| `Kilin/Features/Root/RootView.swift` (`ChatsTab`) | на широком экране (iPad, Mac) — `NavigationSplitView`: список слева (`ChatListView(isSidebar:)`), справа первый экран из `chatPath`, поверх — остальные; на iPhone — `NavigationStack`. Путь один — при смене ширины окна чат остаётся открытым. Таб-бар в чате на iPhone прячет стек (`hidesTabBar` по пути), а не `ChatView`: иначе после «назад» он появлялся рывком после анимации. В правой колонке iPad/Mac таб-бар не прячется |
| `Kilin/Calls/WebRTCClient.swift` | `RTCPeerConnection` на своей `DispatchQueue`, non-trickle → trickle |
| `Kilin/Stores/ChatStore.swift` | открытый чат: обновление по сигналу потока (опрос 20 с, без потока — 2 с), отправка через `Outbox` (`pending`), реакции, «печатает», закрепы, отложенные, поиск, расшифровка. Ленту запрашивает с `compact=1` (`APIClient.messages`): сервер не кладёт в каждое сообщение фото-аватарку отправителя (до 300 КБ × 200 сообщений на каждое обновление — от этого лагали появление сообщений и анимации: главный поток и сеть были заняты), а аватарки участников группы `ChatStore` подставляет из `members` (`fillAvatars`/`adoptMemberAvatars`, `ChatView` грузит участников сам); на диск лента пишется без них. Не возвращать аватар в `Message` из ответа ленты. Устаревшие ответы опроса отбрасываются (`refreshGeneration`, `mutationsInFlight`), лента по дням считается в сторе (`sections`, один пересчёт на обновление — `batch`). Сигналы потока склеиваются (`requestRefresh`), черновик пишется на диск с паузой. Прокрутку к низу держит `defaultScrollAnchor(.bottom, for: .sizeChanges)` — не добавлять поверх анимированный `scrollTo` и анимации с отскоком у панели ввода (от них лента тряслась) |
| `Kilin/Features/Chat/ChatTimeline.swift` | группировка ленты по дням и сериям; стабильный id строки (локальный id своего сообщения остаётся после подтверждения сервером) |
| `Kilin/Features/Chat/SendFlight.swift` | анимация отправки: пузырь вылетает из кнопки «Отправить» (`SendFlight`, точка вылета — `ChatStore.sendOrigin`, строка — `ChatStore.launch`), строки ленты доезжают вверх на его высоту (`FeedLift`, прирост высоты ленты ловит `ChatView`), стрелка на кнопке «выстреливает» (`sendArrowLaunch`). Только отрисовка (offset/scale/opacity) — раскладку и прокрутку не трогает; Reduce Motion — только проявление. Чужое сообщение, пришедшее, пока лента у низа, тоже «доезжает» через `FeedLift`, а `ChatView.settleIncoming` плавно доводит ленту до самого низа; оно проявляется так же (`IncomingArrival`, свежие — `ChatStore.arrivals`; в чате с Kilin не нужно — живой пузырь сменяется готовым на месте) |
| `Kilin/Features/Chat/ChatMotion.swift` | единое «движение» чата: длительность прокрутки зависит от расстояния (`scroll(distance:)`; к низу — `ChatView.scrollToBottom` с мягкой доводкой — ленивая лента уточняет высоты и иначе останавливается мимо), переход к сообщению без мгновенного скачка (`jump` + `settle`, рамка — после приезда), граница «у низа» с запасом `nearBottom`/`farFromBottom` (кнопка «вниз» не мигает), резинка свайп-ответа без излома (`rubberBand`), пружины возврата. Расстояние до низа — `FeedMetrics` (обычный класс: на каждом кадре прокрутки экран перерисовываться не должен). Новую анимацию ленты брать отсюда, а не писать литералом |
| `Kilin/Features/Chat/SwipeToReplyGesture.swift` | свайп «ответить» на UIKit-распознавателе — не конфликтует с прокруткой ленты |
| `Kilin/Stores/ChatListStore.swift` | список чатов, папки, закреплённые чаты, снимок для виджета; обновление по сигналу потока, опрос 30 с (без потока — 3 с). Производное (`listed`, `totalUnread`, `unreadChats`, `folderUnread`, `drafts`) пересчитывается в `didSet` и присваивается только при изменении — таб-бар не перерисовывается от каждого опроса; список анимируется, только когда чаты поменялись местами; значок и виджет обновляются, только если их данные изменились |
| `Kilin/Features/Chats/ChatListView.swift`, `ChatRow.swift`, `ChatFilterBar.swift`, `ChatListSkeleton.swift`, `FolderEditorView.swift` | список чатов и папки: панель фильтров закреплена под поиском (`safeAreaBar`) и не перестраивается при смене фильтра (пустое состояние — `overlay`), выбранный фильтр помнится (`@SceneStorage`), выделение капсулы переезжает (`matchedGeometryEffect`), долгое нажатие на папку — изменить / прочитать все / удалить. Скорость: видимые чаты считаются один раз в `body` и передаются вниз, строка `ChatRow` — `Equatable` (`.equatable()`), счётчики капсул и черновики готовит `ChatListStore` — не возвращать вычисления по всему списку в строки и капсулы. Закреплённые — на своём фоне (`ChatRowBackground`), непрочитанные со звуком — кольцо у аватарки, черновик — «Черновик:» (`LocalCache.drafts`, сигнал `.kilinDraftChanged`), компактный режим — `ChatRow.compactKey` («Оформление»), первая загрузка — `ChatListSkeleton`. Редактор — черновик с «Сохранить», новая папка открывается сразу, длина названия — в UTF-16, как считает сервер |
| `ChatListStore.listed`, `Features/Settings/SettingsView.swift` (`openSaved`), `SystemNoticeFooter` в `ChatView` | «Избранное» в списке чатов не показывается — открывается из профиля (строка «Избранное», в стеке настроек); на его месте — «Системные уведомления» (`ChatKind.system`, `sys:<userId>`, галочка `VerifiedBadge`): только чтение, внизу кнопка звука, у сообщений нет «Ответить»/«Пожаловаться». Список запрашивается с `?system=1`; push этого чата — категория `NOTICE` (без «Ответить», NSE не делает из него communication notification). Пересылка и «Поделиться» «Избранное» видят, «Системные уведомления» — нет |
| `Kilin/Features/Plus/PlusView.swift`, `Kilin/Stores/PlanStore.swift`, `PlanOverview` в `Shared/Models.swift` | «Kilin Plus»: строка в настройках (`SettingsLabel`, справа «Скоро») открывает обычный экран-список `PlusView` — возможности, сравнение с бесплатным, стоимость; только системные компоненты, без своей отрисовки. Каталог отдаёт сервер (`GET /api/plan`), пока нет ответа — встроенный `PlanOverview.fallback` (зеркало `src/lib/plans.ts`, править вместе). Покупка закрыта: кнопка неактивна при любом ответе, пока `PlanStore.purchaseImplemented == false` (включать вместе со StoreKit), вместо неё — «Сообщить, когда откроется» (`POST /api/plan {notify}`). Сервер может скрыть строку (`visible: false`) |
| `Kilin/Features/Channels/*`, `ChannelBrief`/`ChannelInfo`/`ChannelCard`/`ChannelRights` в `Shared/Models.swift`, `ChannelPostRights` в `MessageRow.swift` | каналы, как в Telegram: `ChatKind.channel`, список запрашивается с `?channels=1`. В ленте (`ChatView`, `MessageRow(channel:)`) посты стоят слева от имени канала, под ними — просмотры (`eye`) и подпись автора; подписчику вместо поля ввода — `ChannelFooter` (кнопка звука), админу — обычная панель ввода; меню поста — по правам из сводки чата (`ChatSummary.channel.rights`). Просмотры отмечает `ChatStore.viewed` (пачкой, `POST …/views`). Создание — `NewChannelView` (публичное имя проверяется по мере ввода, `ChannelName`), поиск — `ChannelDirectoryView`, публичный канал без подписки — `ChannelPreviewSheet` (ссылка `kilin://channel/<имя>` → `AppModel.openChannel`), «О канале» с настройками, правами админов и списком подписчиков — `ChannelInfoView` (маршрут `.channelInfo`). Пересылка и «Поделиться» видят только каналы, где можно писать (`ChatSummary.canPost`) |
| `Kilin/Features/Chat/BotViews.swift`, `BotInfo`/`MessageButton`/`ButtonAnswer` в `Shared/Models.swift`, `ChatStore` (`botInfo`, `pressButton`, `commandSuggestions`) | боты, как в Telegram: `isBot` у собеседника (`ChatSummary.isBotChat`) — пометка «БОТ» в списке и профиле, в шапке «бот», у пустого чата — описание бота и «Запустить» (сообщение `/start`); под сообщением бота кнопки (`BotButtons`, `Message.buttons`): `url` открывается ссылкой, остальные — `POST …/messages/:mid/callback` (`APIClient.pressButton`), ответ бота — подсказка (`app.notice`) или окно (`alert`); «/» в поле ввода — подсказки команд (`CommandSuggestions`, команды из `GET /api/chats/:id` → `bot`; нажатие отправляет команду сразу — `ChatStore.pickCommand`/`sendCommand`); «/команды» в тексте сообщений в личном чате с ботом — ссылки `kilin-command://run/<имя>` (`MarkdownInline.markCommands`, обработчик `\.onCommandTap` ставит `MessageRow` из `MessageActions.runCommand`, в других чатах команды — обычный текст); клавиатура бота по ширине пузыря — `BubbleColumn` в `MessageRow.swift` (часть колонки с `MatchesBubbleWidthKey`). Боту нельзя позвонить. Создаёт ботов служебный `botfather` — обычный чат; строка «Создать бота» в настройках (`SettingsView.helpSection`) открывает его. Лимит текста — `Palette.maxMessageLength` (4096), пост канала — `maxChannelPostLength`, Kilin — `KilinAssistant.maxPromptLength` |
| `Kilin/Stores/AssistantStream.swift`, `Kilin/Features/Chat/AssistantViews.swift` | чат с ИИ-ассистентом Kilin (бывшая «Поддержка», логин `support`, `KilinAssistant` в `Shared/Models.swift`): поток хода ответа `GET /api/chats/<id>/assistant` (SSE, текст копится и выводится порциями ~20 раз в секунду (`dripStep`: ровная «печать», `done` выводит остаток сразу)), живой пузырь, ошибка с «Повторить», приветствие с подсказками, согласие на передачу переписки ИИ (App Store 5.1.2(i); `AssistantConsent` в `Shared/Models.swift`, хранится в группе приложений — его читает и «Поделиться»). Стоп — кнопка вместо микрофона (`ComposerView`), «Ответить заново» и «Очистить переписку» — `ChatStore`. Голосовые для Kilin расшифровываются сразу после отправки. Нейросеть вызывает сервер (`src/lib/assistant*.ts`), ключа в приложении нет |
| `Kilin/Design/MarkdownParser.swift` | разбор Markdown по блокам: заголовки, списки (вложенные, чек-листы), цитаты, код (незакрытый — до конца, для потока), таблицы GFM, разделители. Отрисовка — `MarkdownText` (строчная разметка — `AttributedString(markdown:)`), превью без разметки — `MarkdownText.plain` |
| `Kilin/Stores/RealtimeClient.swift` | поток `/api/events` (SSE): сигнал `.kilinRealtimeChange`, переподключение с паузой |
| `Kilin/Stores/Outbox.swift` | очередь неотправленных на диске: переживает перезапуск, досылает по сети/сигналу, `clientId` против дублей |
| `Kilin/Features/Chat/ChatExtras.swift` | плашка закреплённых, поиск по чату, выбор времени и список отложенных |
| Группы: `ChatStore` (`mentionSuggestions`, `recordingChanged`), `ComposerView` (`MentionSuggestions`), `GroupInfoView` (ссылка-приглашение), `ChatView` (`ReadersSheet`), `SettingsView` (`GroupInvitesView`) | упоминания «@» с подсказками участников, значок `MentionBadge` в списке; «записывает голосовое/видео» (`POST …/typing {kind}`, `TypingActivity`); ссылка `kilin://join/<код>` → `AppModel.openInvite` → лист `InviteSheet` в `RootView`; «Кто прочитал» у своих сообщений в группе |
| `Features/Settings/SettingsView.swift` (`PrivacyView`, `AudiencePickerView`, `AccountTTLView`), `PrivacySettings` в `Shared/Models.swift` | «Конфиденциальность»: время захода, звонки, приглашения в группы, заблокированные, самоудаление аккаунта (`privacy` в `/api/profile`). Скрытое время — `lastSeenHidden` → «был(а) недавно» (`Formatters.presence(hidden:)`). Старый сервер без `privacy` — строк про время, звонки и удаление нет |
| `Kilin/Features/Chat/ComposerTextView.swift`, `ComposerFormatMenu.swift` | поле ввода — свой `UITextView` (`UIViewRepresentable`), не SwiftUI `TextField`: только так в системное меню выделения добавляется «Формат» (жирный, курсив, зачёркнутый, моноширинный, спойлер `\|\|…\|\|`) — делегат `editMenuForTextInRanges` (iOS 26; однодиапазонный в iOS 27 устарел). Растёт до 6 строк (`sizeThatFits`), фокус — `@State focused` в `ComposerView` (не `@FocusState`: он не управляет UIKit-полем), текст снаружи переносится только без `markedTextRange`. Спойлер рисует `MarkdownInline` (ссылка `kilin-spoiler://`, закрыт `░` до нажатия) |
| `Kilin/Features/Chat/ChatTips.swift` | подсказки новичкам (TipKit, `TipGroup(.ordered)`) над полем ввода: свайп-ответ, двойной тап ❤️, меню сообщения, форматирование. `Tips.configure` — в `KilinApp.init`; сделал действие — `ChatTips.*Used()` гасит подсказку |
| `ChatListView` (`GlobalSearchRow`), `AppModel.openMessage`/`pendingJump` | поиск по всем чатам (`GET /api/search`): раздел «Сообщения» под найденными чатами, нажатие открывает чат и прокручивает к сообщению |
| `Kilin/Features/Chat/AttachmentSheet.swift` | лист «+» в чате: сетка фото/видео из медиатеки, альбомы, камера первой плиткой (живое превью — `CameraPreview.swift`, только если доступ к камере уже дан), выбор до 10 с номерами (несколько — уходят альбомом), долгое нажатие — крупный предпросмотр, подпись = черновик чата. Выбор (`AttachmentAction`) выполняет `ComposerView` после закрытия листа: «Файлы» и системная медиатека открываются уже без листа |
| `Kilin/Features/Chat/AlbumGrid.swift` | альбом в пузыре: раскладка рядов `AlbumLayout` (как `albumRows` в вебе), плитки. Склейку сообщений с одним `albumId` делает `ChatTimeline` (`TimelineRow.album`), листание в просмотре — `MediaPager` в `MediaViewer.swift` |
| `Kilin/Media/PhotoLibrary.swift` | PhotoKit: доступ (полный / «только выбранные» / нет), альбомы, миниатюры потоком (черновая → чёткая), оригиналы для отправки с докачкой из iCloud |
| `Shared/Localization.swift`, `Shared/Localizable.xcstrings`, `Kilin/InfoPlist.xcstrings` | локализация (правило 6): `L`/`Lp`/`Localization.server`, каталог строк на всех таргетах (лежит в `Shared/`), тексты системных запросов доступа (`InfoPlist.xcstrings`). Тесты идут по-русски независимо от языка симулятора (`Localization.bundle`); проверки каталога — `KilinTests/LocalizationTests.swift` |
| `Kilin/Intelligence/Transcriber.swift` | расшифровка голосовых (`SFSpeechRecognizer`, на устройстве, если язык поддерживается) |
| `KilinWidget/` | виджет «Чаты Kilin» (WidgetKit): читает `WidgetSnapshot` из группы приложений |
| `KilinShare/` | «Поделиться → Kilin»: текст, ссылка, фото; отправляет сам, токен — из общей группы Keychain. Чат с Kilin показывается только после согласия (`AssistantConsent`) |
| `Kilin/Stores/MediaStore.swift`, `LocalCache.swift` | медиа с Bearer на диск, кэш/черновики. Размер фото/видео (`width`/`height`) клиент шлёт с файлом, сервер отдаёт в `attachment` — рамка в ленте сразу нужной пропорции; для старых сообщений пропорции запоминает `MediaAspect` |
| `Kilin/Media/*` | сжатие фото/видео под лимиты data-URL, запись голосовых |
| `Kilin/Media/VideoNoteRecorder.swift`, `Kilin/Features/Chat/RoundVideoView.swift` | кружки (видеосообщения), как в Telegram: кнопка справа в `ComposerView` — нажатие переключает микрофон ↔ камеру (`@AppStorage("kilin.recordVideoNote")`), удержание пишет, отпустили — отправлено, вверх — без рук, влево — отмена. Фронтальная камера до 60 с, `MediaEncoder.videoNote` режет квадрат 480×480; на сервер — `video` с `round: true` (старые сборки видят обычное видео). Видоискатель при записи — посреди ленты (`VideoNoteRecordingOverlay` в `ChatView`, рекордер — `ChatStore.videoNote`), подсказка «удерживайте…» — один раз. Слой видоискателя (`VideoNoteRecorder.previewLayer`) подключается к сессии до записи: любая смена конфигурации сессии во время записи обрывает файл (кружок уходил «на 0 секунд»). Длина проверяется по самому файлу; запись, кончившаяся сама, завершается через `onAutoStop`. В ленте — круг без пузыря, играет в ленте со звуком (`RoundVideoPlayer`). В чате с Kilin — только голосовые |
| `Kilin/Features/*` | экраны; самые крупные — `ChatView`, `MessageRow`, `ComposerView` |
| `Kilin/Design/*` | `AvatarView` (фото уменьшается при декодировании до размера кружка — `DataURL.image(_:maxPixelSize:)`; лого Kilin — `KilinAvatarFace`, рисуется в рамке `size`: без неё растягивается на весь экран), `Glass.swift`, `MarkdownText`, форматтеры |
| `Kilin/Features/Settings/AppIconPicker.swift`, `Tools/app-icons.py` | выбор иконки в «Оформлении»: основная `AppIcon` (чёрная), альтернативные `AppIconLight` (белая) и `AppIconAuto` (по теме системы) — их имена в `ASSETCATALOG_COMPILER_ALTERNATE_APPICON_NAMES`. Все иконки и миниатюры `icon-preview-*` рисует скрипт |
| `Kilin/Design/TabIcons.swift` | иконки вкладок, нарисованные кодом (сетка 24×24): контур/заливка и кадры анимации выбора. Системный таб-бар не проигрывает `symbolEffect`, поэтому `MainTabView` меняет кадры сам (60 к/с, по времени). Аватарка «Профиля» — `TabAvatar.popFrames` |
| `Kilin/Design/Theme.swift` | оформление: светлая/тёмная (`AppearanceMode`), темы чата (`ChatTheme`, готовые — `presets`), `ThemeStore` в окружении (UserDefaults), обои `ChatWallpaper`. Экраны — `Features/Settings/AppearanceView`, `ThemeEditorView`. Акцент — через `.tint` в `RootView`: вместо `Color.accentColor` писать `.tint` или `themes.current.accentColor` |
| `Shared/*` | модели, `APIClient`, Keychain, `AppConfig` — общие с расширением |
| `KilinNotificationService/` | NSE: аватар отправителя в уведомлении |
| `Config/` | `Kilin.xcconfig` (адрес сервера, Bundle ID), Info.plist, entitlements (платные и `-Free`) |
| `*/PrivacyInfo.xcprivacy` | манифесты приватности приложения и каждого расширения: новое «required reason» API (UserDefaults, время файлов и т. п.) или новые собираемые данные — дописать сюда |

Проект использует синхронизируемые папки (`PBXFileSystemSynchronizedRootGroup`):
новый файл в `Kilin/`, `Shared/`, `KilinTests/` и папках расширений подхватывается сам —
`project.pbxproj` для этого править не нужно.

## Правила

1. **Не выдумывать API.** Сомнение в сигнатуре — проверить по документации
   Apple (`https://developer.apple.com/tutorials/data/documentation/<путь>.json`).
   Всё из iOS 27 — только за `if #available(iOS 27, *)` с фолбэком.
2. **Серверный контракт** — `../docs/api.md`. Меняем сервер → правим
   `src/app/api/*`, справочник и Swift-модели в `Shared/Models.swift` в одном
   изменении (скилл `kilin-api-change`). id чатов с `:` — всегда через
   `APIClient.segment`. Новые поля — с мягким декодированием.
3. **`Shared/` собирается в приложение и все три расширения** (NSE, виджет,
   «Поделиться»): там нельзя API, недоступные расширениям
   (`UIApplication.shared` и т. п.), и типы из `Kilin/`. Настройки, которые
   нужны расширениям, — в `AppConfig.sharedDefaults`, не в `UserDefaults.standard`.
4. **Звонки:** на каждый VoIP-push — сразу `reportNewIncomingCall`, иначе iOS
   перестанет доставлять VoIP. Не выполнять `CXAnswerCallAction`, пока WebRTC
   не готов. Аудио — `RTCAudioSession.useManualAudio` + `didActivate/didDeactivate`.
5. **Стекло:** стандартные компоненты вместо своих; несколько стеклянных
   элементов — в одном `GlassEffectContainer`; `.clear` — только поверх
   медиа/экрана звонка; не задавать фоны барам.
6. **Локализация:** исходный язык — русский, переводы (en, uk, de, es, fr, pt-BR, it, tr, pl) —
   в `Shared/Localizable.xcstrings` (ключ — русский текст, `%@` — подстановка, склонения —
   `variations.plural`). `Text("Русский")`, `Button`, `.navigationTitle` и т. п. с литералом каталог
   подхватывает сам; там, где строка — обычный `String` (уведомления, модели, алерты, `switch`),
   писать `L("Русский")` / `L("Привет, %@", name)` (`Shared/Localization.swift`), с числом и
   склонением — `Lp("%lld участников", n)`. Новая строка → ключ и все 9 переводов в каталог, иначе
   в других языках останется по-русски. Даты — только через `Formatters` (язык интерфейса).
   Тексты от сервера (ошибки) — `Localization.server` (в `APIClient` уже), их русский текст тоже
   ключ каталога. Русский литерал, который нельзя переводить (промт нейросети, лог, id,
   raw value, сообщение для модераторов), остаётся обычной строкой. Язык меняется в системных
   настройках (строка «Язык» открывает их), сервер узнаёт его из `Accept-Language`.
7. **Логи:** `os.Logger`; токены и тексты сообщений не логировать.
8. **Секреты** не коммитить: ключ APNs — только в переменных окружения сервера.

## Проверка изменений

В облачной сессии (Linux) **нет Xcode и Swift** — собрать и запустить
приложение нельзя. Поэтому:
- `node ../.claude/skills/swift-syntax-check/scripts/check.mjs` (из корня —
  `node .claude/skills/swift-syntax-check/scripts/check.mjs`): новые ошибки
  разбора в изменённых `.swift` (скобки, опечатки, оборванные выражения).
  Типы и concurrency он не проверяет. Тот же прогон — в CI на каждый PR;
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
| Виджет «Чаты Kilin» | `widgetkit` |
| Медиатека, камера, `AttachmentSheet`, `PhotoLibrary` | `photokit` |
| Расшифровка голосовых (`Transcriber`) | `speech-recognition` |
| `FoundationModels`, быстрые ответы | `apple-on-device-ai` |
| String Catalog, переводы, форматтеры дат и чисел | `ios-localization` |
| Синтаксис Swift в облаке без Xcode | `swift-syntax-check` |
| Меняется то, что приложение шлёт/получает | `kilin-api-change` |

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
- Переводы сделаны без носителей языка и не сверялись в Xcode — каталог собран скриптом,
  вёрстку на длинных языках (de, fr, pl) и арабское/иврит-письмо (RTL пока нет) нужно
  проверить глазами. BotFather и справочник ботов остаются русскими.
- Синхронизация — поток SSE `/api/events` + редкий опрос. Пагинация ленты
  и медиа вне JSON — доработки сервера (см. план, этап 0).
- Правки аудита 09.2026 (лого Kilin, согласие в «Поделиться», манифесты
  расширений, имя звонящего) проверены только синтаксически — нужна сборка
  в Xcode. Прочие находки по iOS (Swift 5, ответ из уведомления в чат Kilin
  без согласия и др.) — `../docs/audit-2026-09.md`.
- Код ещё не собирался компилятором Swift (см. `README.md`, раздел «Важно»).
