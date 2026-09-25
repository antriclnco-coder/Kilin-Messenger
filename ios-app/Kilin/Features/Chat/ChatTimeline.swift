import Foundation

/// Строка ленты: сообщение и его место в серии подряд идущих от одного автора.
struct ChatRow: Identifiable, Equatable {
    /// Стабильный id строки: у своего сообщения остаётся локальным и после
    /// того, как сервер выдал настоящий id, — пузырь не пересоздаётся.
    var id: String
    var message: Message
    var first: Bool
    var last: Bool
}

/// Сообщения одного дня.
struct ChatDay: Identifiable, Equatable {
    var date: Date
    var rows: [ChatRow]
    var id: Date { date }
}

enum ChatTimeline {
    /// По дням; подряд идущие сообщения одного автора (в пределах 5 минут) — серия.
    static func sections(_ messages: [Message], stableIds: [String: String] = [:]) -> [ChatDay] {
        let calendar = Calendar.current
        func sameRun(_ a: Message?, _ b: Message) -> Bool {
            guard let a else { return false }
            return a.sender == b.sender && a.isOwn == b.isOwn
                && abs(a.timestamp - b.timestamp) < 5 * 60 * 1000
                && calendar.isDate(a.date, inSameDayAs: b.date)
        }

        var result: [ChatDay] = []
        for (index, message) in messages.enumerated() {
            let previous = index > 0 ? messages[index - 1] : nil
            let next = index + 1 < messages.count ? messages[index + 1] : nil
            let row = ChatRow(
                id: stableIds[message.id] ?? message.id,
                message: message,
                first: !sameRun(previous, message),
                last: next.map { !sameRun(message, $0) } ?? true
            )
            let day = calendar.startOfDay(for: message.date)
            if result.last?.date == day {
                result[result.count - 1].rows.append(row)
            } else {
                result.append(ChatDay(date: day, rows: [row]))
            }
        }
        return result
    }
}
