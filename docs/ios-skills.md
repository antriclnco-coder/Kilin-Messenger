# Скиллы для iOS-разработки Kilin

Собрано 25.09.2026. Скиллы — папки с `SKILL.md` в формате Agent Skills:
Claude Code сам подключает нужный, когда задача подходит под его описание,
или его можно вызвать явно (`/swiftui-pro`). Копии лежат в `.claude/skills/`,
поэтому работают в любой сессии с этим репозиторием без установки.

Отбор: только известные авторы из iOS-сообщества, свежие версии (2026),
лицензии, совместимые с App Store. Из каждого скилла убраны логотипы,
файлы для других агентов (`agents/openai.yaml`) и тестовые наборы (`evals/`);
текст не менялся. Скрипты есть только в `swiftui-expert-skill/scripts`
(разбор трасс Instruments через `xctrace`, работает только на Mac).

## Установлено в `.claude/skills/`

| Скилл | Для чего в Kilin | Автор, источник | Лицензия |
|---|---|---|---|
| `swiftui-pro` | ревью SwiftUI: современные API, поддерживаемость, производительность | Paul Hudson — [twostraws/SwiftUI-Agent-Skill](https://github.com/twostraws/SwiftUI-Agent-Skill) | MIT |
| `swiftui-expert-skill` | подробный справочник: `@Observable`, списки, навигация, анимации, Liquid Glass, iOS 26+ | Antoine van der Lee — [AvdLee/SwiftUI-Agent-Skill](https://github.com/AvdLee/SwiftUI-Agent-Skill) | MIT |
| `swiftui-liquid-glass` | `glassEffect`, `GlassEffectContainer`, `glassEffectID`, стеклянные кнопки | Thomas Ricouard — [Dimillian/Skills](https://github.com/Dimillian/Skills) | MIT |
| `swiftui-view-refactor` | разбить большие экраны (`ChatView`, `MessageRow`) на подвью | Thomas Ricouard — [Dimillian/Skills](https://github.com/Dimillian/Skills) | MIT |
| `swiftui-performance-audit` | лента на 1000+ сообщений, лишние перерисовки | Thomas Ricouard — [Dimillian/Skills](https://github.com/Dimillian/Skills) | MIT |
| `ios-debugger-agent` | сборка, запуск и отладка на симуляторе через XcodeBuildMCP (только Mac) | Thomas Ricouard — [Dimillian/Skills](https://github.com/Dimillian/Skills) | MIT |
| `swift-concurrency` | Swift 6, `@MainActor`, `Sendable`, `@concurrent`, миграция с `@unchecked Sendable` | Antoine van der Lee — [AvdLee/Swift-Concurrency-Agent-Skill](https://github.com/AvdLee/Swift-Concurrency-Agent-Skill) | MIT |
| `swift-testing-pro` | тесты на Swift Testing (`KilinTests`) | Paul Hudson — [twostraws/Swift-Testing-Agent-Skill](https://github.com/twostraws/Swift-Testing-Agent-Skill) | MIT |
| `callkit` | CallKit + PushKit: входящие/исходящие, VoIP-push, аудиосессия | [dpearson2699/swift-ios-skills](https://github.com/dpearson2699/swift-ios-skills) | PolyForm Perimeter 1.0.0¹ |
| `push-notifications` | APNs, Notification Service Extension, действия из уведомлений | [dpearson2699/swift-ios-skills](https://github.com/dpearson2699/swift-ios-skills) | PolyForm Perimeter 1.0.0¹ |
| `background-execution` | фоновые режимы, `BGTaskScheduler`, фоновые загрузки | Anton Novoselov — [n0an/Background-Execution-Agent-Skill](https://github.com/n0an/Background-Execution-Agent-Skill) | MIT |
| `swift-security-expert` | Keychain, access groups, CryptoKit, ATS | Ivan Magda — [ivan-magda/swift-security-skill](https://github.com/ivan-magda/swift-security-skill) | MIT |
| `ios-accessibility` | VoiceOver, Dynamic Type, Reduce Motion/Transparency | Daniel Devesa — [dadederk/iOS-Accessibility-Agent-Skill](https://github.com/dadederk/iOS-Accessibility-Agent-Skill) | MIT |
| `observability` | `Logger`, приватность в логах, signposts, MetricKit | Anton Novoselov — [n0an/Observability-Agent-Skill](https://github.com/n0an/Observability-Agent-Skill) | MIT |
| `appstore-review` | проверка перед отправкой в App Store (правила 1.2, 5.1.1(v) и др.) | Dann Beauregard — [3paws-ai/mobile-ai-skills](https://github.com/3paws-ai/mobile-ai-skills) | MIT |
| `ios-code-audit` | полный аудит: баги, мёртвый код, concurrency, безопасность | Chad Etzel — [jazzychad/ios-code-audit](https://github.com/jazzychad/ios-code-audit) | MIT |

¹ PolyForm Perimeter разрешает использование и распространение с сохранением
строки `Required Notice` (она в `LICENSE` внутри папки) для любых целей,
кроме создания продукта-конкурента самим скиллам. Мессенджер им не конкурирует.

## Найдено, но не установлено

Не нужны сейчас или дублируют установленные. Подключить при необходимости —
скопировать папку со `SKILL.md` в `.claude/skills/`.

| Скилл | Когда пригодится |
|---|---|
| [Swift Concurrency Pro](https://github.com/twostraws/Swift-Concurrency-Agent-Skill), [Swift Concurrency Expert (Dimillian)](https://github.com/Dimillian/Skills) | альтернатива `swift-concurrency` |
| [Swift Testing Expert](https://github.com/AvdLee/Swift-Testing-Agent-Skill) | альтернатива `swift-testing-pro` |
| [SwiftUI UI Patterns](https://github.com/Dimillian/Skills) | примеры навигации, листов, сеток |
| [SwiftData Pro](https://github.com/twostraws/SwiftData-Agent-Skill) | если кэш переедет с JSON на SwiftData (так в ТЗ) |
| [App Store Changelog](https://github.com/Dimillian/Skills) | «Что нового» к релизу из git-истории |
| [App Store Connect CLI](https://github.com/rudrankriyam/app-store-connect-cli-skills) | TestFlight, метаданные, выкладка из терминала (нужен `asc`) |
| [iOS Simulator Skill](https://github.com/conorluddy/ios-simulator-skill) | управление симулятором (только Mac) |
| [swift-ios-skills](https://github.com/dpearson2699/swift-ios-skills) — ещё 80+ | `swiftui-webkit`, `avkit`, `photokit`, `apple-on-device-ai`, `ios-localization`, `app-intents`, `widgetkit`, `activitykit` и др. |
| [claude-code-apple-skills](https://github.com/rshankras/claude-code-apple-skills) | генераторы шаблонного кода (онбординг, настройки, пагинация) |

Сводные каталоги: [twostraws/swift-agent-skills](https://github.com/twostraws/swift-agent-skills)
(ручной отбор Paul Hudson), [Techopolis/awesome-ios-ai](https://github.com/Techopolis/awesome-ios-ai).

## Инструменты (не скиллы)

- [XcodeBuildMCP](https://github.com/getsentry/XcodeBuildMCP) — MCP-сервер
  для сборки, тестов и управления симулятором из Claude Code на Mac.
  Нужен для `ios-debugger-agent`. Установка на Mac: `brew tap getsentry/xcodebuildmcp && brew install xcodebuildmcp`
  или `npx -y xcodebuildmcp@latest mcp`.
- В облачной сессии Claude Code (Linux) Xcode нет: собрать iOS-приложение
  там нельзя, только писать и ревьюить код. Сборка и тесты — на Mac.

## Обновление

Скиллы — снимок на дату выше. Чтобы обновить: склонировать репозиторий
автора и заменить папку в `.claude/skills/` целиком (без `assets/`,
`agents/`, `evals/`), проверить дифф глазами — скилл выполняется как
инструкция для агента, чужой текст надо читать перед подключением.
