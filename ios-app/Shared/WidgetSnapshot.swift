import Foundation

/// Снимок для виджета «Kilin»: непрочитанные и верх списка чатов.
/// Приложение пишет его в общую папку группы при каждом обновлении списка,
/// виджет только читает. Фото-аватарки не кладём — снимок должен быть лёгким.
struct WidgetSnapshot: Codable, Hashable {
    struct Chat: Codable, Hashable, Identifiable {
        var id: String
        var name: String
        var emoji: String?
        var color: String?
        var gradient: Int?
        var unread: Int
        var muted: Bool
        var pinned: Bool
        var lastText: String
        var lastAt: Double?
    }

    var totalUnread: Int
    var chats: [Chat]
    var updatedAt: Double

    static let empty = WidgetSnapshot(totalUnread: 0, chats: [], updatedAt: 0)

    private static var fileURL: URL {
        AppConfig.sharedContainer.appendingPathComponent("widget-snapshot.json")
    }

    static func load() -> WidgetSnapshot {
        guard let data = try? Data(contentsOf: fileURL),
              let snapshot = try? JSONDecoder().decode(WidgetSnapshot.self, from: data)
        else { return .empty }
        return snapshot
    }

    func save() {
        if let data = try? JSONEncoder().encode(self) {
            try? data.write(to: Self.fileURL, options: .atomic)
        }
    }

    static func clear() {
        try? FileManager.default.removeItem(at: fileURL)
    }
}

extension WidgetSnapshot {
    /// Пример для галереи виджетов.
    static let preview = WidgetSnapshot(
        totalUnread: 3,
        chats: [
            Chat(id: "1", name: "Анна", emoji: "🦊", color: nil, gradient: 1, unread: 2, muted: false, pinned: true,
                 lastText: L("Скинешь договор до пятницы?"), lastAt: nil),
            Chat(id: "2", name: L("Команда"), emoji: nil, color: "#7c3aed", gradient: nil, unread: 1, muted: false, pinned: false,
                 lastText: L("Созвон в 15:00"), lastAt: nil),
            Chat(id: "3", name: "Избранное", emoji: "🔖", color: nil, gradient: 2, unread: 0, muted: false, pinned: false,
                 lastText: L("Список покупок"), lastAt: nil),
        ],
        updatedAt: 0
    )
}
