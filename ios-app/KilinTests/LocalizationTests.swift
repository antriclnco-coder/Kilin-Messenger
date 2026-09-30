import Testing
import Foundation
@testable import Kilin

@Suite("Локализация")
struct LocalizationTests {
    @Test func everySupportedLanguageIsInTheBundle() {
        let available = Set(Bundle.main.localizations)
        for code in Localization.supported {
            #expect(available.contains(code), "нет языка \(code) в приложении")
        }
    }

    @Test func translatesPlainStrings() throws {
        let expected = [
            "en": "Send", "uk": "Надіслати", "de": "Senden", "es": "Enviar", "fr": "Envoyer",
            "pt-BR": "Enviar", "it": "Invia", "tr": "Gönder", "pl": "Wyślij",
        ]
        for (code, word) in expected {
            let bundle = try #require(Localization.bundle(for: code), "нет пакета \(code)")
            #expect(bundle.localizedString(forKey: "Отправить", value: nil, table: nil) == word)
        }
    }

    @Test func pluralFormsFollowLanguageRules() throws {
        func text(_ code: String, _ count: Int) throws -> String {
            let bundle = try #require(Localization.bundle(for: code))
            return Localization.plural("%lld участников", count, in: bundle, locale: Locale(identifier: code))
        }
        #expect(try text("ru", 1) == "1 участник")
        #expect(try text("ru", 3) == "3 участника")
        #expect(try text("ru", 11) == "11 участников")
        #expect(try text("uk", 2) == "2 учасники")
        #expect(try text("uk", 5) == "5 учасників")
        #expect(try text("en", 1) == "1 member")
        #expect(try text("en", 2) == "2 members")
        #expect(try text("pl", 1) == "1 uczestnik")
        #expect(try text("pl", 5) == "5 uczestników")
        #expect(try text("de", 1) == "1 Mitglied")
    }

    @Test func interpolatesArguments() throws {
        let bundle = try #require(Localization.bundle(for: "de"))
        let format = bundle.localizedString(forKey: "сегодня в %@", value: nil, table: nil)
        #expect(String(format: format, "19:00") == "heute um 19:00")
    }

    @Test func translatesServerMessages() throws {
        let en = try #require(Localization.bundle(for: "en"))
        let locale = Locale(identifier: "en")
        #expect(Localization.server("Чат не найден", in: en, locale: locale) == "Chat not found")
        // Число из текста подставляется в шаблон.
        #expect(
            Localization.server("Пароль должен быть не короче 8 символов", in: en, locale: locale)
                == "Password must be at least 8 characters"
        )
        // Незнакомый текст остаётся как есть.
        #expect(Localization.server("Что-то ещё", in: en, locale: locale) == "Что-то ещё")
    }

    @Test func matchesDeviceLanguages() {
        #expect(Localization.match(["ru-RU"]) == "ru")
        #expect(Localization.match(["uk-UA", "en"]) == "uk")
        #expect(Localization.match(["pt-PT"]) == "pt-BR")
        #expect(Localization.match(["es-419"]) == "es")
        // Первый язык списка без перевода — идём к следующему.
        #expect(Localization.match(["kk-KZ", "de-DE"]) == "de")
        // Языков приложения нет вовсе — английский, а не русский.
        #expect(Localization.match(["zh-Hans-CN", "ja-JP"]) == "en")
        #expect(Localization.match([]) == "en")
    }

    @Test func serverLanguageIsTwoLetters() {
        #expect(Localization.serverLanguage.count == 2)
    }
}
