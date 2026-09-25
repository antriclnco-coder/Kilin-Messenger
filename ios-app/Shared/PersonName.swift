import Foundation

/// Имя и фамилия одной строкой; пусто — nil.
enum PersonName {
    static let maxLength = 40

    static func full(_ first: String?, _ last: String?) -> String? {
        let joined = [first, last]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        return joined.isEmpty ? nil : joined
    }

    /// Лишние пробелы внутри и по краям убираем, как сервер.
    static func clean(_ value: String) -> String {
        value.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
}
