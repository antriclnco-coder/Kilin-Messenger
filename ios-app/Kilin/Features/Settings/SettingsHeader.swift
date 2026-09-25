import SwiftUI

/// Шапка настроек, как в Telegram: крупный аватар, имя
/// и одна строка «телефон · @логин». Нажатие на аватар — редактирование.
struct SettingsHeader: View {
    var username: String
    var fullName: String?
    var phone: String?
    var style: AvatarStyle
    var onEdit: () -> Void

    var body: some View {
        VStack(spacing: 12) {
            Button(action: onEdit) {
                AvatarView(name: fullName ?? username, style: style, size: 100)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Изменить профиль")

            VStack(spacing: 4) {
                Text(title)
                    .font(.title2.weight(.semibold))
                    .multilineTextAlignment(.center)
                if !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                        .textSelection(.enabled)
                }
            }
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .contain)
    }

    private var title: String {
        if let fullName { return fullName }
        return username.isEmpty ? "Kilin" : "@\(username)"
    }

    /// «+7 912 345-67-89 · @login»: без логина, если он уже в заголовке.
    private var subtitle: String {
        var parts: [String] = []
        if let phone { parts.append(PhoneCountry.display(phone)) }
        if fullName != nil, !username.isEmpty { parts.append("@\(username)") }
        return parts.joined(separator: " · ")
    }
}
