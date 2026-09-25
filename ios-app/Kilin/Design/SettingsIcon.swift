import SwiftUI

/// Значок строки настроек: контурная иконка из `Assets.xcassets`
/// (`settings-*`, шаблонная — красится в цвет) на мягкой плашке.
/// Цвет — акцент текущей темы, у опасных действий — красный.
struct SettingsIcon: View {
    var name: String
    var destructive = false

    @Environment(\.colorScheme) private var colorScheme
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 30

    var body: some View {
        Image("settings-\(name)")
            .renderingMode(.template)
            .resizable()
            .scaledToFit()
            .frame(width: size * 0.64, height: size * 0.64)
            .foregroundStyle(color)
            .frame(width: size, height: size)
            .background(color.opacity(colorScheme == .dark ? 0.22 : 0.14), in: .rect(cornerRadius: size * 0.28))
            .accessibilityHidden(true)
    }

    private var color: AnyShapeStyle {
        destructive ? AnyShapeStyle(Color.red) : AnyShapeStyle(.tint)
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
