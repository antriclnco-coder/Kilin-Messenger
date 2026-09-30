import SwiftUI

/// Строка контакта: аватар, имя, номер (если он виден) или логин.
struct ContactRow: View {
    var contact: Contact

    var body: some View {
        HStack(spacing: 12) {
            AvatarView(name: contact.displayName, style: contact.style, size: 42, online: contact.online && !KilinAssistant.isKilin(contact.username), assistant: KilinAssistant.isKilin(contact.username))
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(contact.displayName)
                        .font(.body.weight(.medium))
                        .lineLimit(1)
                    if contact.username == KilinAssistant.username { VerifiedBadge() }
                }
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private var subtitle: String {
        if KilinAssistant.isKilin(contact.username) { return L("ИИ-ассистент") }
        let handle = contact.phone.map(PhoneCountry.display) ?? "@\(contact.username)"
        return contact.online ? L("%@ · в сети", "\(handle)") : handle
    }
}
