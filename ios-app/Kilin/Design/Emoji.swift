import Foundation

enum Emoji {
    /// Сообщение из 1–3 эмодзи (без текста) — показываем крупно, без пузыря.
    static func isJumbo(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 3 else { return false }
        return trimmed.allSatisfy(isEmoji)
    }

    /// Цифры и `#` формально тоже эмодзи (из них собираются 1️⃣ и #️⃣),
    /// поэтому одиночный символ считаем эмодзи, только если он по умолчанию
    /// рисуется картинкой; составные (❤️, 👍🏽, 👨‍👩‍👧) — по первому символу.
    static func isEmoji(_ character: Character) -> Bool {
        let scalars = character.unicodeScalars
        guard let first = scalars.first else { return false }
        if first.properties.isEmojiPresentation { return true }
        return scalars.count > 1 && first.properties.isEmoji
    }
}
