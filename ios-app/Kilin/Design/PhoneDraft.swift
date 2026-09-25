import Foundation

/// Номер в форме: страна и цифры после кода.
struct PhoneDraft: Equatable {
    var country: PhoneCountry = .ru
    var local = ""

    init(phone: String? = nil) {
        guard let phone, let country = PhoneCountry.of(phone) else { return }
        self.country = country
        local = String(phone.filter(\.isNumber).dropFirst(country.code.count))
    }

    var isEmpty: Bool { local.isEmpty }
    /// Полный номер; nil — пусто или не хватает цифр.
    var phone: String? { country.phone(local: local) }
    /// Начали вводить, но не до конца.
    var isIncomplete: Bool { !isEmpty && phone == nil }
    var missingDigits: Int { country.digits - local.count }
}
