import SwiftUI

/// Значок строки настроек: контурная иконка из `Assets.xcassets`
/// (`settings-*`, шаблонная — красится в белый) на цветной плашке, как
/// в системных настройках. Цвет зависит от значка, у опасных действий — красный.
struct SettingsIcon: View {
    var name: String
    var destructive = false

    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 30

    var body: some View {
        Image("settings-\(name)")
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .frame(width: size * 0.62, height: size * 0.62)
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(color.gradient, in: .rect(cornerRadius: size * 0.26))
            .accessibilityHidden(true)
    }

    private var color: Color {
        if destructive { return .red }
        switch name {
        case "sparkles": return .purple
        case "bookmark": return .orange
        case "profile": return .blue
        case "bell": return .red
        case "lock": return .green
        case "devices": return .gray
        case "appearance": return .pink
        case "kilin": return .teal
        case "bot": return .cyan
        case "info": return .indigo
        case "language": return .orange
        default: return .blue
        }
    }
}

/// Подпись строки настроек: значок и название.
struct SettingsLabel: View {
    var title: String
    var icon: String
    var destructive = false

    var body: some View {
        Label {
            Text(title)
                .foregroundStyle(destructive ? Color.red : Color.primary)
        } icon: {
            SettingsIcon(name: icon, destructive: destructive)
        }
    }
}
