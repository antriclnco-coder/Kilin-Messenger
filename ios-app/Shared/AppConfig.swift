import Foundation

/// Настройки, общие для приложения и расширения уведомлений.
/// Значения по умолчанию приходят из Info.plist (а туда — из Config/Kilin.xcconfig).
enum AppConfig {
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

    /// Сервер Kilin, если в сборке адрес не задан.
    private static let fallbackServerURL = URL(string: "https://13-143-134-118.sslip.io")!

    /// Адрес сервера — из сборки (Config/Kilin.xcconfig), пользователь его не выбирает.
    static let serverURL: URL = {
        // Раньше адрес можно было ввести вручную на экране входа — забываем его.
        sharedDefaults.removeObject(forKey: "kilin.serverURL")
        let raw = ((Bundle.main.object(forInfoDictionaryKey: "KILIN_BASE_URL") as? String) ?? "")
            .trimmingCharacters(in: .whitespaces)
        guard let url = URL(string: raw), url.scheme == "https", let host = url.host(),
              !host.isEmpty, !host.contains("example.com")
        else { return fallbackServerURL }
        return url
    }()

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
