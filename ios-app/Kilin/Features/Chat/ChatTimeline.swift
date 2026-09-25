import Foundation

/// Строка ленты: сообщение и его место в серии подряд идущих от одного автора.
struct TimelineRow: Identifiable, Equatable {
    /// Стабильный id строки: у своего сообщения остаётся локальным и после
    /// того, как сервер выдал настоящий id, — пузырь не пересоздаётся.
    var id: String
    var message: Message
    var first: Bool
    var last: Bool
    /// Альбом: все его фото и видео по порядку (первое — `message`, с подписью).
    /// Пусто у обычного сообщения.
    var album: [Message] = []
}

/// Сообщения одного дня.
struct TimelineDay: Identifiable, Equatable {
    var date: Date
    var rows: [TimelineRow]
    var id: Date { date }
}

enum ChatTimeline {
    /// По дням; подряд идущие сообщения одного автора (в пределах 5 минут) — серия.
    /// Подряд идущие фото/видео одного альбома — одна строка.
    static func sections(_ messages: [Message], stableIds: [String: String] = [:]) -> [TimelineDay] {
        let calendar = Calendar.current
        func sameRun(_ a: Message?, _ b: Message) -> Bool {
            guard let a else { return false }
            return a.sender == b.sender && a.isOwn == b.isOwn
                && abs(a.timestamp - b.timestamp) < 5 * 60 * 1000
                && calendar.isDate(a.date, inSameDayAs: b.date)
        }

        let units = albums(messages, calendar: calendar)
        var result: [TimelineDay] = []
        for (index, unit) in units.enumerated() {
            let message = unit[0]
            let previous = index > 0 ? units[index - 1].last : nil
            let next = index + 1 < units.count ? units[index + 1].first : nil
            let row = TimelineRow(
                id: stableIds[message.id] ?? message.id,
                message: message,
                first: !sameRun(previous, message),
                last: next.map { !sameRun(unit[unit.count - 1], $0) } ?? true,
                album: unit.count > 1 ? unit : []
            )
            let day = calendar.startOfDay(for: message.date)
            if result.last?.date == day {
                result[result.count - 1].rows.append(row)
            } else {
                result.append(TimelineDay(date: day, rows: [row]))
            }
        }
        return result
    }

    /// Склейка альбомов: одно сообщение — группа из одного.
    static func albums(_ messages: [Message], calendar: Calendar = .current) -> [[Message]] {
        var units: [[Message]] = []
        for message in messages {
            if let albumId = message.albumId, message.isVisualMedia,
               let previous = units.last?.last,
               previous.albumId == albumId, previous.isVisualMedia,
               previous.sender == message.sender, previous.isOwn == message.isOwn,
               calendar.isDate(previous.date, inSameDayAs: message.date) {
                units[units.count - 1].append(message)
            } else {
                units.append([message])
            }
        }
        return units
    }
}

extension Message {
    /// Фото или видео — то, что собирается в альбом.
    var isVisualMedia: Bool {
        attachment?.kind == .image || attachment?.kind == .video
    }
}
