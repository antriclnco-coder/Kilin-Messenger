import SwiftUI
#if canImport(FoundationModels)
import FoundationModels
#endif

/// Быстрые ответы на последнее входящее сообщение — модель Apple Intelligence
/// на самом устройстве (Foundation Models, iOS 26). Текст никуда не уходит.
/// Если Apple Intelligence недоступна или выключена — функция просто скрыта.
@MainActor
@Observable
final class SmartReplyModel {
    var suggestions: [String] = []

    static let settingKey = "kilin.smartReplies"

    static var isEnabled: Bool {
        get { UserDefaults.standard.object(forKey: settingKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: settingKey) }
    }

    static var isSupported: Bool {
        #if canImport(FoundationModels)
        if case .available = SystemLanguageModel.default.availability { return true }
        #endif
        return false
    }

    private var lastSourceId: String?

    func update(for messages: [Message], isGroup: Bool) async {
        guard Self.isEnabled, Self.isSupported,
              let last = messages.last, !last.isOwn, !last.text.isEmpty, !last.isPending
        else {
            suggestions = []
            return
        }
        guard last.id != lastSourceId else { return }
        lastSourceId = last.id
        suggestions = []

        // Немного контекста: последние реплики разговора.
        let context = messages.suffix(6).map { message in
            "\(message.isOwn ? "Я" : message.sender): \(message.text.prefix(300))"
        }.joined(separator: "\n")

        #if canImport(FoundationModels)
        do {
            let session = LanguageModelSession {
                """
                Ты помогаешь быстро ответить в мессенджере. Предложи три коротких \
                (до 6 слов) естественных варианта ответа от лица «Я» на языке \
                собеседника. Каждый вариант с новой строки, без нумерации, кавычек и пояснений.
                """
            }
            let response = try await session.respond(to: "Переписка:\n\(context)\n\nВарианты ответа:")
            guard lastSourceId == last.id else { return }
            let lines = response.content
                .split(whereSeparator: \.isNewline)
                .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: " -•*\"«»0123456789.)")) }
                .filter { !$0.isEmpty && $0.count <= 60 }
            withAnimation(.snappy) { suggestions = Array(lines.prefix(3)) }
        } catch {
            suggestions = []
        }
        #endif
    }
}
