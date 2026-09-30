import SwiftUI

/// Палитра аватарок — та же, что в веб-версии (src/lib/palette.ts).
enum Palette {
    static let colors: [String] = [
        "#2563eb", "#dc2626", "#059669", "#d97706",
        "#7c3aed", "#db2777", "#0d9488", "#475569",
    ]

    /// Градиенты 135° — из левого верхнего угла в правый нижний.
    static let gradients: [(String, String)] = [
        ("#667eea", "#764ba2"),
        ("#f093fb", "#f5576c"),
        ("#4facfe", "#00f2fe"),
        ("#43e97b", "#38f9d7"),
        ("#fa709a", "#fee140"),
        ("#30cfd0", "#330867"),
    ]

    static let emoji: [String] = [
        "😀", "😎", "🤓", "🥳", "😇", "🤩",
        "🦊", "🐱", "🐼", "🐸", "🐵", "🦄",
        "🚀", "⭐", "🔥", "⚡", "🌈", "🎮",
        "🎧", "🍕", "🌵", "🐳", "🦋", "🍀",
    ]

    /// Реакции, которые принимает сервер.
    static let reactions: [String] = ["👍", "❤️", "😂", "😮", "😢", "🔥", "🎉"]

    static let savedEmoji = "🔖"
    static let savedGradient = 2

    // Лимиты сервера.
    static let maxMessageLength = 4096
    /// Пост канала — до 10 000 символов.
    static let maxChannelPostLength = 10000
    static let maxBioLength = 280
    static let maxGroupTitle = 60
    static let maxChannelTitle = 60
    static let maxChannelDescription = 255
    static let maxAvatarDataURL = 300_000
    static let maxImageDataURL = 1_500_000
    static let maxVideoDataURL = 6_000_000
    static let maxAudioDataURL = 1_500_000

    static func gradient(_ index: Int) -> LinearGradient? {
        guard gradients.indices.contains(index) else { return nil }
        let pair = gradients[index]
        return LinearGradient(
            colors: [Color(hex: pair.0), Color(hex: pair.1)],
            startPoint: .topLeading,
            endPoint: .bottomTrailing
        )
    }

    /// Фон аватарки: градиент важнее цвета; nil — нейтральный системный.
    static func background(for style: AvatarStyle) -> AnyShapeStyle? {
        if let index = style.gradient, let gradient = gradient(index) {
            return AnyShapeStyle(gradient)
        }
        if let color = style.color {
            return AnyShapeStyle(Color(hex: color))
        }
        return nil
    }

    /// Стабильный цвет для инициалов, если своего фона нет.
    static func fallbackColor(for name: String) -> Color {
        let sum = name.unicodeScalars.reduce(0) { $0 &+ Int($1.value) }
        return Color(hex: colors[abs(sum) % colors.count])
    }
}

extension Color {
    init(hex: String) {
        var text = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.hasPrefix("#") { text.removeFirst() }
        var value: UInt64 = 0
        Scanner(string: text).scanHexInt64(&value)
        let r, g, b: Double
        if text.count == 6 {
            r = Double((value >> 16) & 0xFF) / 255
            g = Double((value >> 8) & 0xFF) / 255
            b = Double(value & 0xFF) / 255
        } else {
            r = 0.5; g = 0.5; b = 0.5
        }
        self.init(red: r, green: g, blue: b)
    }
}
