import Foundation

enum Formatters {
    private static let time: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ru_RU")
        f.dateFormat = "HH:mm"
        return f
    }()

    private static let dayMonth: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ru_RU")
        f.dateFormat = "d MMMM"
        return f
    }()

    private static let dayMonthYear: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ru_RU")
        f.dateFormat = "d MMMM yyyy"
        return f
    }()

    private static let shortDate: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ru_RU")
        f.dateFormat = "dd.MM.yy"
        return f
    }()

    private static let weekday: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "ru_RU")
        f.dateFormat = "EE"
        return f
    }()

    static func time(_ date: Date) -> String { time.string(from: date) }

    /// Время в списке чатов: сегодня — часы, на неделе — день, иначе дата.
    static func listStamp(_ date: Date) -> String {
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return time.string(from: date) }
        if calendar.isDateInYesterday(date) { return "вчера" }
        if let days = calendar.dateComponents([.day], from: date, to: .now).day, days < 7 {
            return weekday.string(from: date)
        }
        return shortDate.string(from: date)
    }

    /// Когда уйдёт отложенное: «сегодня в 19:00», «завтра в 09:00», «28 сентября в 09:00».
    static func scheduleStamp(_ date: Date) -> String {
        let calendar = Calendar.current
        let clock = time.string(from: date)
        if calendar.isDateInToday(date) { return "сегодня в \(clock)" }
        if calendar.isDateInTomorrow(date) { return "завтра в \(clock)" }
        return "\(dayMonth.string(from: date)) в \(clock)"
    }

    /// Заголовок дня в ленте.
    static func dayTitle(_ date: Date) -> String {
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return "Сегодня" }
        if calendar.isDateInYesterday(date) { return "Вчера" }
        if calendar.isDate(date, equalTo: .now, toGranularity: .year) { return dayMonth.string(from: date) }
        return dayMonthYear.string(from: date)
    }

    static func memberSince(_ ms: Double) -> String {
        "в Kilin с " + dayMonthYear.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    /// «в сети» / «был(а) 5 мин назад»; скрыл время — «был(а) недавно».
    static func presence(online: Bool, lastSeenAt: Double?, hidden: Bool = false) -> String {
        if online { return "в сети" }
        if hidden { return "был(а) недавно" }
        guard let lastSeenAt, lastSeenAt > 0 else { return "не в сети" }
        let date = Date(timeIntervalSince1970: lastSeenAt / 1000)
        let minutes = Int(Date.now.timeIntervalSince(date) / 60)
        if minutes < 1 { return "был(а) только что" }
        if minutes < 60 { return "был(а) \(minutes) мин назад" }
        if Calendar.current.isDateInToday(date) { return "был(а) в \(time.string(from: date))" }
        if Calendar.current.isDateInYesterday(date) { return "был(а) вчера в \(time.string(from: date))" }
        return "был(а) \(dayMonth.string(from: date))"
    }

    static func duration(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds.rounded()))
        return String(format: "%d:%02d", total / 60, total % 60)
    }

    static func members(_ count: Int) -> String {
        "\(count) \(plural(count, "участник", "участника", "участников"))"
    }

    /// «1 подписчик», «3 подписчика», «5 подписчиков».
    static func subscribers(_ count: Int) -> String {
        "\(count) \(plural(count, "подписчик", "подписчика", "подписчиков"))"
    }

    /// «1 чат», «3 чата», «5 чатов»; ноль — «пусто».
    static func chatCount(_ count: Int) -> String {
        count == 0 ? "пусто" : "\(count) \(plural(count, "чат", "чата", "чатов"))"
    }

    /// Форма слова для числа: один, два–четыре, пять и больше.
    static func plural(_ count: Int, _ one: String, _ few: String, _ many: String) -> String {
        let mod10 = count % 10, mod100 = count % 100
        if mod10 == 1 && mod100 != 11 { return one }
        if (2...4).contains(mod10) && !(12...14).contains(mod100) { return few }
        return many
    }

    static func typing(_ names: [String], isGroup: Bool) -> String? {
        guard !names.isEmpty else { return nil }
        if !isGroup { return "печатает…" }
        if names.count == 1 { return "\(names[0]) печатает…" }
        return "\(names.count) печатают…"
    }

    /// То же с видом действия: «записывает голосовое…», «записывает видео…».
    /// Новый сервер присылает `activity`; старый — только имена.
    static func typing(_ names: [String], activity: [TypingActivity], isGroup: Bool) -> String? {
        guard !activity.isEmpty else { return typing(names, isGroup: isGroup) }
        if activity.count > 1 {
            return isGroup ? "\(activity.count) печатают…" : "печатает…"
        }
        let action = switch activity[0].kind {
        case .text: "печатает…"
        case .voice: "записывает голосовое…"
        case .video: "записывает видео…"
        }
        return isGroup ? "\(activity[0].username) \(action)" : action
    }
}
