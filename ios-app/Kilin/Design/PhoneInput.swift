import SwiftUI

/// Номер телефона: страна (флаг и код) в меню и цифры после кода.
/// Оформление поля — у вызывающего экрана. `local` — только цифры,
/// текст в поле форматируется на лету: 912 345-67-89.
struct PhoneInput<Field: Hashable>: View {
    @Binding var country: PhoneCountry
    @Binding var local: String
    var focus: FocusState<Field?>.Binding
    var field: Field

    @State private var text = ""

    var body: some View {
        HStack(spacing: 10) {
            Menu {
                Picker("Страна", selection: $country) {
                    ForEach(PhoneCountry.allCases) { country in
                        Text("\(country.flag) \(country.name) +\(country.code)").tag(country)
                    }
                }
            } label: {
                HStack(spacing: 4) {
                    Text("\(country.flag) +\(country.code)")
                        .monospacedDigit()
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
                .foregroundStyle(.primary)
            }
            .accessibilityLabel(L("Страна: %@, код +%@", "\(country.name)", "\(country.code)"))

            TextField(country.example, text: $text)
                .keyboardType(.phonePad)
                .textContentType(.telephoneNumber)
                .monospacedDigit()
                .focused(focus, equals: field)
                .accessibilityLabel("Номер телефона")
        }
        .onAppear { text = country.format(local: local) }
        .onChange(of: text) { _, newValue in
            let digits = country.localDigits(from: newValue)
            if digits != local { local = digits }
            let formatted = country.format(local: digits)
            if formatted != newValue { text = formatted }
        }
        .onChange(of: country) { _, newCountry in
            local = String(local.prefix(newCountry.digits))
            text = newCountry.format(local: local)
        }
        .onChange(of: local) { _, newValue in
            // Номер поменяли снаружи (сбросили форму) — обновляем поле.
            if country.localDigits(from: text) != newValue { text = country.format(local: newValue) }
        }
    }
}
