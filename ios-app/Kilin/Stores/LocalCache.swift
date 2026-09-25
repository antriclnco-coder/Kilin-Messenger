import Foundation

/// Кэш на диске для мгновенного открытия: список чатов, последние сообщения,
/// черновики. Лежит в контейнере группы приложений, чтобы им пользовалось
/// и расширение уведомлений.
enum LocalCache {
    private static let folder: URL = {
        let url = AppConfig.sharedContainer.appendingPathComponent("Cache", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }()

    private static func file(_ name: String) -> URL {
        folder.appendingPathComponent(APIClient.segment(name) + ".json")
    }

    static func save<T: Encodable>(_ value: T, as name: String) {
        let url = file(name)
        DispatchQueue.global(qos: .utility).async {
            if let data = try? JSONEncoder().encode(value) {
                try? data.write(to: url, options: .atomic)
            }
        }
    }

    static func load<T: Decodable>(_ type: T.Type, from name: String) -> T? {
        guard let data = try? Data(contentsOf: file(name)) else { return nil }
        return try? JSONDecoder().decode(type, from: data)
    }

    static func clearAll() {
        try? FileManager.default.removeItem(at: folder)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        MediaStore.clearDiskCache()
    }

    // Черновики по чатам.
    private static let draftsKey = "kilin.drafts"

    static func draft(for chatId: String) -> String {
        (AppConfig.sharedDefaults.dictionary(forKey: draftsKey) as? [String: String])?[chatId] ?? ""
    }

    static func setDraft(_ text: String, for chatId: String) {
        var drafts = (AppConfig.sharedDefaults.dictionary(forKey: draftsKey) as? [String: String]) ?? [:]
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        drafts[chatId] = trimmed.isEmpty ? nil : text
        AppConfig.sharedDefaults.set(drafts, forKey: draftsKey)
    }
}
