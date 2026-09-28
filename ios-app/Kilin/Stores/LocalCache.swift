import Foundation

extension Notification.Name {
    /// Черновик чата сохранён или стёрт — список чатов обновляет превью.
    static let kilinDraftChanged = Notification.Name("app.kilin.draft.change")
}

/// Кэш на диске для мгновенного открытия: список чатов, последние сообщения,
/// черновики. Лежит в контейнере группы приложений, чтобы им пользовалось
/// и расширение уведомлений.
enum LocalCache {
    private static let folder: URL = {
        let url = AppConfig.sharedContainer.appendingPathComponent("Cache", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }()

    /// Запись и очистка — строго по очереди: иначе старый снимок мог лечь
    /// поверх нового, а запись, начатая до выхода, — вернуть в кэш данные
    /// прошлого аккаунта уже после очистки.
    private static let queue = DispatchQueue(label: "app.kilin.cache", qos: .utility)

    private static func file(_ name: String) -> URL {
        folder.appendingPathComponent(APIClient.segment(name) + ".json")
    }

    static func save<T: Encodable>(_ value: T, as name: String) {
        let url = file(name)
        queue.async {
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
        let folder = self.folder
        queue.async {
            try? FileManager.default.removeItem(at: folder)
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        MediaStore.clearDiskCache()
        AppConfig.sharedDefaults.removeObject(forKey: draftsKey)
        AppConfig.sharedDefaults.removeObject(forKey: strangersKey)
    }

    // Черновики по чатам.
    private static let draftsKey = "kilin.drafts"

    /// Все непустые черновики: список чатов показывает их вместо превью.
    static func drafts() -> [String: String] {
        (AppConfig.sharedDefaults.dictionary(forKey: draftsKey) as? [String: String]) ?? [:]
    }

    static func draft(for chatId: String) -> String {
        drafts()[chatId] ?? ""
    }

    static func setDraft(_ text: String, for chatId: String) {
        var drafts = drafts()
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let next = trimmed.isEmpty ? nil : text
        guard drafts[chatId] != next else { return }
        drafts[chatId] = next
        AppConfig.sharedDefaults.set(drafts, forKey: draftsKey)
        NotificationCenter.default.post(name: .kilinDraftChanged, object: nil)
    }

    // Чаты, где памятку о незнакомце закрыли кнопкой «Понятно» (как в веб-версии).
    private static let strangersKey = "kilin.strangerOk"

    static func isStrangerDismissed(_ chatId: String) -> Bool {
        AppConfig.sharedDefaults.stringArray(forKey: strangersKey)?.contains(chatId) ?? false
    }

    static func dismissStranger(_ chatId: String) {
        var ids = AppConfig.sharedDefaults.stringArray(forKey: strangersKey) ?? []
        guard !ids.contains(chatId) else { return }
        ids.append(chatId)
        AppConfig.sharedDefaults.set(ids, forKey: strangersKey)
    }
}
