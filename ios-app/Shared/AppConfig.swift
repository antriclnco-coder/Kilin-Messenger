import Foundation

/// Настройки, общие для приложения и расширения уведомлений.
/// Значения по умолчанию приходят из Info.plist (а туда — из Config/Kilin.xcconfig).
enum AppConfig {
    private static let serverURLKey = "kilin.serverURL"

    /// Идентификатор группы приложений, если она реально доступна
    /// (с бесплатным Apple ID её нет — тогда живём в своём контейнере).
    static let appGroup: String? = {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "KILIN_APP_GROUP") as? String,
              !group.isEmpty, !group.contains("$("),
              FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group) != nil
        else { return nil }
        return group
    }()

    static let sharedDefaults: UserDefaults = {
        if let appGroup, let defaults = UserDefaults(suiteName: appGroup) { return defaults }
        return .standard
    }()

    /// Папка для кэша, видимая и приложению, и расширению уведомлений.
    static let sharedContainer: URL = {
        if let appGroup,
           let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroup) {
            return url
        }
        return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    }()

    static var defaultServerURL: URL {
        let raw = (Bundle.main.object(forInfoDictionaryKey: "KILIN_BASE_URL") as? String) ?? ""
        return URL(string: raw.trimmingCharacters(in: .whitespaces)) ?? URL(string: "https://kilin.example.com")!
    }

    /// Адрес сервера: выбранный на экране «Сервер» или из сборки.
    static var serverURL: URL {
        get {
            if let saved = sharedDefaults.string(forKey: serverURLKey), let url = URL(string: saved),
               !isRetiredHost(url) {
                return url
            }
            return defaultServerURL
        }
        set {
            var text = newValue.absoluteString
            while text.hasSuffix("/") { text.removeLast() }
            sharedDefaults.set(text, forKey: serverURLKey)
        }
    }

    /// Старый хостинг на Vercel выключен: сохранённый на нём адрес
    /// игнорируем, и приложение само переходит на адрес из сборки.
    static func isRetiredHost(_ url: URL) -> Bool {
        url.host()?.lowercased().hasSuffix("vercel.app") ?? false
    }

    static func resetServerURL() {
        sharedDefaults.removeObject(forKey: serverURLKey)
    }

    static var isServerConfigured: Bool {
        !serverURL.absoluteString.contains("example.com")
    }

    static var bundleID: String { Bundle.main.bundleIdentifier ?? "app.kilin.messenger" }

    /// Сборки из Xcode получают sandbox-токены APNs, TestFlight и App Store — production.
    static var apnsEnvironment: String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }

    static var appVersion: String {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "1"
        return "\(version) (\(build))"
    }
}
