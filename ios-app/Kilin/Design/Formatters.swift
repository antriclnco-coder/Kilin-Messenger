import Foundation

enum Formatters {
    /// Форматтер по шаблону: порядок и названия полей подбирает система для языка интерфейса
    /// (`Localization.locale`). Создаются один раз — язык приложения меняется только с перезапуском.
    private static func formatter(_ template: String) -> DateFormatter {
        let f = DateFormatter()
        f.locale = Localization.locale
        f.setLocalizedDateFormatFromTemplate(template)
        return f
    }

    private static let time = formatter("jm")
    private static let dayMonth = formatter("dMMMM")
    private static let dayMonthYear = formatter("dMMMMy")
    private static let shortDate = formatter("ddMMyy")
    private static let weekday = formatter("EEE")

    static func time(_ date: Date) -> String { time.string(from: date) }

    /// Время в списке чатов: сегодня — часы, на неделе — день, иначе дата.
    static func listStamp(_ date: Date) -> String {
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return time.string(from: date) }
        if calendar.isDateInYesterday(date) { return L("вчера") }
        if let days = calendar.dateComponents([.day], from: date, to: .now).day, days < 7 {
            return weekday.string(from: date)
        }
        return shortDate.string(from: date)
    }

    /// Когда уйдёт отложенное: «сегодня в 19:00», «завтра в 09:00», «28 сентября в 09:00».
    static func scheduleStamp(_ date: Date) -> String {
        let calendar = Calendar.current
        let clock = time.string(from: date)
        if calendar.isDateInToday(date) { return L("сегодня в %@", "\(clock)") }
        if calendar.isDateInTomorrow(date) { return L("завтра в %@", "\(clock)") }
        return L("%@ в %@", "\(dayMonth.string(from: date))", "\(clock)")
    }

    /// Заголовок дня в ленте.
    static func dayTitle(_ date: Date) -> String {
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return L("Сегодня") }
        if calendar.isDateInYesterday(date) { return L("Вчера") }
        if calendar.isDate(date, equalTo: .now, toGranularity: .year) { return dayMonth.string(from: date) }
        return dayMonthYear.string(from: date)
    }

    /// «3 января 2025» — дата регистрации.
    static func memberSinceDate(_ ms: Double) -> String {
        dayMonthYear.string(from: Date(timeIntervalSince1970: ms / 1000))
    }

    /// «в сети» / «был(а) 5 мин назад»; скрыл время — «был(а) недавно».
    static func presence(online: Bool, lastSeenAt: Double?, hidden: Bool = false) -> String {
        if online { return L("в сети") }
        if hidden { return L("был(а) недавно") }
        guard let lastSeenAt, lastSeenAt > 0 else { return L("не в сети") }
        let date = Date(timeIntervalSince1970: lastSeenAt / 1000)
        let minutes = Int(Date.now.timeIntervalSince(date) / 60)
        if minutes < 1 { return L("был(а) только что") }
        if minutes < 60 { return L("был(а) %@ мин назад", "\(minutes)") }
        if Calendar.current.isDateInToday(date) { return L("был(а) в %@", "\(time.string(from: date))") }
        if Calendar.current.isDateInYesterday(date) { return L("был(а) вчера в %@", "\(time.string(from: date))") }
        return L("был(а) %@", "\(dayMonth.string(from: date))")
    }

    static func duration(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds.rounded()))
        return String(format: "%d:%02d", total / 60, total % 60)
    }

    static func members(_ count: Int) -> String {
        Lp("%lld участников", count)
    }

    /// «1 подписчик», «3 подписчика», «5 подписчиков».
    static func subscribers(_ count: Int) -> String {
        Lp("%lld подписчиков", count)
    }

    /// «1 чат», «3 чата», «5 чатов»; ноль — «пусто».
    static func chatCount(_ count: Int) -> String {
        count == 0 ? L("пусто") : Lp("%lld чатов", count)
    }

    static func typing(_ names: [String], isGroup: Bool) -> String? {
        guard !names.isEmpty else { return nil }
        if !isGroup { return L("печатает…") }
        if names.count == 1 { return L("%@ печатает…", "\(names[0])") }
        return L("%@ печатают…", "\(names.count)")
    }

    /// То же с видом действия: «записывает голосовое…», «записывает видео…».
    /// Новый сервер присылает `activity`; старый — только имена.
    static func typing(_ names: [String], activity: [TypingActivity], isGroup: Bool) -> String? {
        guard !activity.isEmpty else { return typing(names, isGroup: isGroup) }
        if activity.count > 1 {
            return isGroup ? L("%@ печатают…", "\(activity.count)") : L("печатает…")
        }
        let action = switch activity[0].kind {
        case .text: L("печатает…")
        case .voice: L("записывает голосовое…")
        case .video: L("записывает видео…")
        }
        return isGroup ? "\(activity[0].username) \(action)" : action
    }
}
