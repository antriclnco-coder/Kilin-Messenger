import Foundation

/// Страна номера телефона. Правила те же, что на сервере (`src/lib/phone.ts`):
/// номер хранится как «+79161234567».
enum PhoneCountry: String, CaseIterable, Identifiable, Hashable {
    case ru, ua, by

    var id: String { rawValue }

    var name: String {
        switch self {
        case .ru: L("Россия")
        case .ua: L("Украина")
        case .by: L("Беларусь")
        }
    }

    var flag: String {
        switch self {
        case .ru: "🇷🇺"
        case .ua: "🇺🇦"
        case .by: "🇧🇾"
        }
    }

    /// Код страны без «+».
    var code: String {
        switch self {
        case .ru: "7"
        case .ua: "380"
        case .by: "375"
        }
    }

    /// Сколько цифр после кода.
    var digits: Int { self == .ru ? 10 : 9 }

    var example: String {
        switch self {
        case .ru: "912 345-67-89"
        case .ua: "50 123 45 67"
        case .by: "29 123-45-67"
        }
    }

    /// Страна по полному номеру (самый длинный подходящий код).
    static func of(_ phone: String) -> PhoneCountry? {
        let digits = phone.filter(\.isNumber)
        return allCases
            .sorted { $0.code.count > $1.code.count }
            .first { digits.hasPrefix($0.code) && digits.count == $0.code.count + $0.digits }
    }

    /// Цифры после кода из того, что ввёл человек: без лишних символов,
    /// без кода страны и российской восьмёрки, если номер вставили целиком.
    func localDigits(from input: String) -> String {
        var digits = input.filter(\.isNumber)
        if digits.count > self.digits {
            if digits.hasPrefix(code) {
                digits.removeFirst(code.count)
            } else if self == .ru, digits.hasPrefix("8") {
                digits.removeFirst()
            }
        }
        return String(digits.prefix(self.digits))
    }

    /// Полный номер или nil, если цифр не хватает.
    func phone(local: String) -> String? {
        let digits = localDigits(from: local)
        return digits.count == self.digits ? "+\(code)\(digits)" : nil
    }

    /// Цифры после кода, как их удобно читать: 912 345-67-89.
    func format(local: String) -> String {
        let digits = Array(local.filter(\.isNumber).prefix(self.digits))
        let sizes = self == .ru ? [3, 3, 2, 2] : [2, 3, 2, 2]
        var parts: [String] = []
        var index = 0
        for size in sizes where index < digits.count {
            parts.append(String(digits[index..<min(index + size, digits.count)]))
            index += size
        }
        guard parts.count > 1 else { return parts.joined() }
        if self == .ua { return parts.joined(separator: " ") }
        return parts[0] + " " + parts.dropFirst().joined(separator: "-")
    }

    /// Полный номер для показа: +7 912 345-67-89.
    static func display(_ phone: String) -> String {
        guard let country = of(phone) else { return phone }
        let local = String(phone.filter(\.isNumber).dropFirst(country.code.count))
        return "+\(country.code) \(country.format(local: local))"
    }
}
