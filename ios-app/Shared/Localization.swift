import Foundation

/// Локализация вне SwiftUI-литералов. Исходный язык каталога `Localizable.xcstrings` — русский:
/// ключ — русский текст, `%@` — подстановка. `Text("Русский текст")` каталог подхватывает сам,
/// `L(...)` нужен там, где строка — обычный `String` (уведомления, подписи в моделях, алерты).
enum Localization {
    /// Пакет с переводами. Тесты идут по-русски, каким бы ни был язык симулятора.
    static var bundle: Bundle { storage.bundle }

    /// Язык интерфейса (`ru`, `uk`, `en`, `pt-BR`…) — по нему же форматируются даты и числа.
    static var languageCode: String { storage.code }

    static var locale: Locale { Locale(identifier: languageCode) }

    /// Языки интерфейса: коды совпадают с языками каталога `Localizable.xcstrings`.
    static let supported = ["ru", "uk", "en", "de", "es", "fr", "pt-BR", "it", "tr", "pl"]

    /// Язык приложения, когда система выбрала бы русский (язык разработки) только потому, что
    /// языка устройства в приложении нет: для «мировых» языков запасной — английский. Для
    /// SwiftUI-литералов (`Text("Русский")`) его подставляют в окружение (`LanguageFallback`).
    static var fallbackLocale: Locale? {
        storage.bundle === Bundle.main || storage.code == "ru" ? nil : Locale(identifier: storage.code)
    }

    /// Первый из языков устройства (или настройки «Язык» приложения), который есть в приложении;
    /// нет ни одного — английский.
    static func match(_ preferred: [String]) -> String {
        let lowered = supported.map { $0.lowercased() }
        for tag in preferred {
            let lower = tag.lowercased()
            if let index = lowered.firstIndex(of: lower) { return supported[index] }
            let primary = lower.split(separator: "-").first.map(String.init) ?? lower
            if let index = lowered.firstIndex(where: { $0 == primary || $0.hasPrefix(primary + "-") }) {
                return supported[index]
            }
        }
        return "en"
    }

    private static let storage = Storage()

    private final class Storage: @unchecked Sendable {
        let bundle: Bundle
        let code: String

        init() {
            // Юнит-тесты сверяют русские тексты и идут по-русски.
            let inTests = ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
            let code = inTests ? "ru" : Localization.match(Locale.preferredLanguages)
            self.code = code
            // Основной пакет сам выбирает язык по настройкам системы. Если он выбрал бы не тот
            // (запасной английский вместо русского), берём пакет нужного языка напрямую.
            if !inTests, Bundle.main.preferredLocalizations.first == code {
                bundle = .main
            } else {
                bundle = Localization.bundle(for: code) ?? .main
            }
        }
    }

    /// Название языка на нём самом («Українська», «Deutsch»).
    static func nativeName(_ code: String) -> String {
        let locale = Locale(identifier: code)
        return (locale.localizedString(forIdentifier: code) ?? code).localizedCapitalized(with: locale)
    }

    /// Пакет языка (`en.lproj`, `pt-BR.lproj`…) внутри приложения — для тестов и проверок.
    static func bundle(for code: String) -> Bundle? {
        Bundle.main.path(forResource: code, ofType: "lproj").flatMap(Bundle.init(path:))
    }

    static func plural(_ key: String, _ count: Int, in bundle: Bundle, locale: Locale) -> String {
        let format = bundle.localizedString(forKey: key, value: nil, table: nil)
        return String(format: format, locale: locale, count)
    }

    /// Текст от сервера (ошибка, служебный заголовок). Сервер пишет по-русски, а русский текст —
    /// ключ каталога; числа в тексте подставляются в `%@`. Незнакомый текст остаётся как есть.
    static func server(_ message: String, in bundle: Bundle = Localization.bundle, locale: Locale = Localization.locale) -> String {
        let missing = "\u{1}"
        let exact = bundle.localizedString(forKey: message, value: missing, table: nil)
        if exact != missing { return exact }

        var numbers: [String] = []
        var template = ""
        var digits = ""
        for character in message {
            if character.isASCII, character.isWholeNumber {
                digits.append(character)
            } else {
                if !digits.isEmpty { numbers.append(digits); template += "%@"; digits = "" }
                template.append(character)
            }
        }
        if !digits.isEmpty { numbers.append(digits); template += "%@" }
        guard !numbers.isEmpty else { return message }

        let format = bundle.localizedString(forKey: template, value: missing, table: nil)
        guard format != missing else { return message }
        return String(format: format, locale: locale, arguments: numbers)
    }

    /// Язык для сервера: он отвечает системными сообщениями, BotFather и Kilin на нём.
    static var serverLanguage: String {
        languageCode.split(separator: "-").first.map(String.init) ?? "ru"
    }
}

/// Локализованная строка. Подстановки — только строки: числа и остальное вызывающий превращает
/// в текст сам (`"\(count)"`), множественные числа — через `Lp`.
func L(_ key: String, _ args: String...) -> String {
    let format = Localization.bundle.localizedString(forKey: key, value: nil, table: nil)
    return args.isEmpty ? format : String(format: format, locale: Localization.locale, arguments: args)
}

/// Строка с числом и склонением («%lld участник/участника/участников»): формы задаёт каталог
/// (`variations.plural`), правила выбирает система по языку.
func Lp(_ key: String, _ count: Int) -> String {
    Localization.plural(key, count, in: Localization.bundle, locale: Localization.locale)
}

private extension String {
    func localizedCapitalized(with locale: Locale) -> String {
        guard let first else { return self }
        return String(first).uppercased(with: locale) + dropFirst()
    }
}
