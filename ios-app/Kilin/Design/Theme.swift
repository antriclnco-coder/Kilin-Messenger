import SwiftUI
import UIKit

/*
  Оформление: светлая/тёмная тема приложения и темы чата — цвет акцента,
  градиент своих пузырей, цвет чужих, обои ленты, скругление пузырей.
  Готовые темы — `ChatTheme.presets`, свои пользователь собирает
  в «Настройки → Оформление». Всё хранится на устройстве (UserDefaults),
  на сервер не уходит.
*/

/// Светлая / тёмная тема приложения.
enum AppearanceMode: String, CaseIterable, Identifiable, Codable, Sendable {
    case system, light, dark

    var id: String { rawValue }

    var title: String {
        switch self {
        case .system: L("Авто")
        case .light: L("Светлая")
        case .dark: L("Тёмная")
        }
    }

    var symbol: String {
        switch self {
        case .system: "circle.lefthalf.filled"
        case .light: "sun.max.fill"
        case .dark: "moon.fill"
        }
    }

    /// nil — как в системе.
    var colorScheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }
}

/// Обои ленты чата.
enum WallpaperStyle: String, CaseIterable, Identifiable, Codable, Sendable {
    /// Системный фон, как раньше.
    case system
    /// Сплошной цвет (первый из `wallpaperColors`).
    case solid
    /// Линейный градиент сверху вниз.
    case gradient
    /// Мягкий «жидкий» градиент (MeshGradient 3×3).
    case mesh

    var id: String { rawValue }

    var title: String {
        switch self {
        case .system: L("Нет")
        case .solid: L("Цвет")
        case .gradient: L("Градиент")
        case .mesh: L("Переливы")
        }
    }
}

/// Тема чата. Цвета — строки `#rrggbb`, как палитра аватарок.
struct ChatTheme: Codable, Hashable, Identifiable, Sendable {
    var id: String
    var name: String
    /// Цвет акцента (кнопки, ссылки, отметки). nil — фирменный синий из Assets.
    var accent: String?
    /// Свои пузыри: 1 цвет — заливка, 2–3 — градиент. Пусто — градиент акцента.
    var outgoing: [String]
    /// Угол градиента своих пузырей в градусах, как в CSS: 0 — снизу вверх, 90 — слева направо.
    var outgoingAngle: Double
    /// Чужие пузыри. nil — белые в светлой теме, тёмно-серые в тёмной.
    var incoming: String?
    var wallpaper: WallpaperStyle
    var wallpaperColors: [String]
    /// Большой радиус скругления пузыря, pt.
    var bubbleRadius: Double
    var isCustom: Bool

    static let maxStops = 3
    static let radiusRange: ClosedRange<Double> = 8...26
    static let defaultRadius: Double = 18

    // MARK: Цвета для экрана

    var accentColor: Color { accent.map(Color.init(hex:)) ?? .accentColor }

    var outgoingFill: AnyShapeStyle {
        switch outgoing.count {
        case 0:
            return AnyShapeStyle(accentColor.gradient)
        case 1:
            return AnyShapeStyle(Color(hex: outgoing[0]))
        default:
            let (start, end) = Self.points(angle: outgoingAngle)
            return AnyShapeStyle(LinearGradient(colors: outgoing.map(Color.init(hex:)), startPoint: start, endPoint: end))
        }
    }

    /// Текст на своих пузырях: белый на тёмном, почти чёрный на светлом.
    var outgoingText: Color {
        let stops = outgoing.isEmpty ? [accent ?? "#2563eb"] : outgoing
        return Self.isLight(stops) ? Self.darkText : .white
    }

    var incomingFill: AnyShapeStyle {
        incoming.map { AnyShapeStyle(Color(hex: $0)) } ?? AnyShapeStyle(Self.defaultIncoming)
    }

    /// Пузырь собеседника по умолчанию: в светлой теме — белый (как в Telegram),
    /// в тёмной — прежний системный серый.
    static let defaultIncoming = Color(UIColor { traits in
        traits.userInterfaceStyle == .dark ? .systemGray5 : .white
    })

    /// Фон ленты без обоев: в светлой теме — светло-серый, чтобы белые
    /// пузыри собеседника на нём читались; в тёмной — прежний чёрный.
    static let plainWallpaper = Color(UIColor { traits in
        traits.userInterfaceStyle == .dark
            ? .systemBackground
            : UIColor(red: 0.925, green: 0.933, blue: 0.945, alpha: 1)
    })

    var incomingText: Color {
        guard let incoming else { return .primary }
        return Self.isLight([incoming]) ? Self.darkText : .white
    }

    /// Цвет обводки цитаты и прочих акцентов внутри своего пузыря.
    func onBubble(own: Bool) -> Color { own ? outgoingText : (incoming == nil ? accentColor : incomingText) }

    private static let darkText = Color(white: 0.08)

    // MARK: Вспомогательное

    /// Начало и конец линейного градиента по углу в стиле CSS.
    static func points(angle: Double) -> (UnitPoint, UnitPoint) {
        let radians = angle * .pi / 180
        let dx = sin(radians) / 2, dy = -cos(radians) / 2
        return (UnitPoint(x: 0.5 - dx, y: 0.5 - dy), UnitPoint(x: 0.5 + dx, y: 0.5 + dy))
    }

    /// Средняя яркость (WCAG relative luminance) выше порога — фон светлый.
    static func isLight(_ hexes: [String]) -> Bool {
        let values = hexes.compactMap(luminance)
        guard !values.isEmpty else { return false }
        return values.reduce(0, +) / Double(values.count) > 0.45
    }

    static func luminance(_ hex: String) -> Double? {
        guard let (r, g, b) = rgb(hex) else { return nil }
        func linear(_ c: Double) -> Double { c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
    }

    static func rgb(_ hex: String) -> (Double, Double, Double)? {
        var text = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.hasPrefix("#") { text.removeFirst() }
        guard text.count == 6, let value = UInt32(text, radix: 16) else { return nil }
        return (
            Double((value >> 16) & 0xFF) / 255,
            Double((value >> 8) & 0xFF) / 255,
            Double(value & 0xFF) / 255
        )
    }
}

// MARK: - Готовые темы

extension ChatTheme {
    static let classic = ChatTheme(
        id: "classic", name: L("Классика"), accent: nil, outgoing: [], outgoingAngle: 135,
        incoming: nil, wallpaper: .system, wallpaperColors: [], bubbleRadius: defaultRadius, isCustom: false
    )

    static let presets: [ChatTheme] = [
        classic,
        ChatTheme(
            id: "sunset", name: L("Закат"), accent: "#f5576c", outgoing: ["#f093fb", "#f5576c"], outgoingAngle: 135,
            incoming: nil, wallpaper: .mesh, wallpaperColors: ["#ffd3a5", "#fd6585", "#fbc2eb"],
            bubbleRadius: 20, isCustom: false
        ),
        ChatTheme(
            id: "ocean", name: L("Океан"), accent: "#0284c7", outgoing: ["#4facfe", "#0061ff"], outgoingAngle: 160,
            incoming: nil, wallpaper: .gradient, wallpaperColors: ["#e0f2fe", "#bae6fd"],
            bubbleRadius: defaultRadius, isCustom: false
        ),
        ChatTheme(
            id: "mint", name: L("Мята"), accent: "#059669", outgoing: ["#43e97b", "#38f9d7"], outgoingAngle: 135,
            incoming: nil, wallpaper: .mesh, wallpaperColors: ["#d1fae5", "#a7f3d0", "#ecfeff"],
            bubbleRadius: 22, isCustom: false
        ),
        ChatTheme(
            id: "neon", name: L("Неон"), accent: "#a855f7", outgoing: ["#8b5cf6", "#ec4899", "#f97316"], outgoingAngle: 120,
            incoming: "#1f1b2e", wallpaper: .mesh, wallpaperColors: ["#0f0c29", "#302b63", "#24243e"],
            bubbleRadius: 20, isCustom: false
        ),
        ChatTheme(
            id: "lavender", name: L("Лаванда"), accent: "#7c3aed", outgoing: ["#667eea", "#764ba2"], outgoingAngle: 135,
            incoming: nil, wallpaper: .gradient, wallpaperColors: ["#f3e8ff", "#e0e7ff"],
            bubbleRadius: defaultRadius, isCustom: false
        ),
        ChatTheme(
            id: "peach", name: L("Персик"), accent: "#ea580c", outgoing: ["#fa709a", "#fee140"], outgoingAngle: 135,
            incoming: "#fff7ed", wallpaper: .solid, wallpaperColors: ["#ffedd5"],
            bubbleRadius: 24, isCustom: false
        ),
        ChatTheme(
            id: "graphite", name: L("Графит"), accent: "#475569", outgoing: ["#334155"], outgoingAngle: 135,
            incoming: nil, wallpaper: .system, wallpaperColors: [],
            bubbleRadius: 12, isCustom: false
        ),
    ]

    /// Заготовка своей темы — копия текущей, чтобы было от чего оттолкнуться.
    static func draft(from base: ChatTheme) -> ChatTheme {
        var theme = base
        theme.id = UUID().uuidString
        theme.name = base.isCustom ? L("%@ — копия", "\(base.name)") : L("Моя тема")
        theme.isCustom = true
        if theme.outgoing.isEmpty { theme.outgoing = ["#667eea", "#764ba2"] }
        if theme.accent == nil { theme.accent = theme.outgoing.first }
        if theme.wallpaperColors.isEmpty { theme.wallpaperColors = ["#e0e7ff", "#fbcfe8", "#cffafe"] }
        return theme
    }
}

// MARK: - Хранилище

/// Выбранная тема и свои темы. Один экземпляр на приложение, в окружении SwiftUI.
@Observable
@MainActor
final class ThemeStore {
    static let shared = ThemeStore()

    var appearance: AppearanceMode {
        didSet { defaults.set(appearance.rawValue, forKey: Keys.appearance) }
    }

    private(set) var selectedID: String {
        didSet { defaults.set(selectedID, forKey: Keys.selected) }
    }

    private(set) var customThemes: [ChatTheme] {
        didSet {
            if let data = try? JSONEncoder().encode(customThemes) {
                defaults.set(data, forKey: Keys.custom)
            }
        }
    }

    private let defaults: UserDefaults

    private enum Keys {
        static let appearance = "theme.appearance"
        static let selected = "theme.selected"
        static let custom = "theme.custom"
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        appearance = defaults.string(forKey: Keys.appearance).flatMap(AppearanceMode.init(rawValue:)) ?? .system
        selectedID = defaults.string(forKey: Keys.selected) ?? ChatTheme.classic.id
        customThemes = defaults.data(forKey: Keys.custom)
            .flatMap { try? JSONDecoder().decode([ChatTheme].self, from: $0) } ?? []
    }

    var allThemes: [ChatTheme] { ChatTheme.presets + customThemes }

    /// Текущая тема; удалённая или неизвестная — «Классика».
    var current: ChatTheme {
        allThemes.first { $0.id == selectedID } ?? .classic
    }

    func select(_ theme: ChatTheme) {
        selectedID = theme.id
    }

    /// Сохраняет свою тему (новую или изменённую) и сразу включает её.
    func save(_ theme: ChatTheme) {
        var theme = theme
        theme.isCustom = true
        theme.name = theme.name.trimmingCharacters(in: .whitespacesAndNewlines)
        if theme.name.isEmpty { theme.name = L("Моя тема") }
        if let index = customThemes.firstIndex(where: { $0.id == theme.id }) {
            customThemes[index] = theme
        } else {
            customThemes.append(theme)
        }
        selectedID = theme.id
    }

    func delete(_ theme: ChatTheme) {
        customThemes.removeAll { $0.id == theme.id }
        if selectedID == theme.id { selectedID = ChatTheme.classic.id }
    }
}

// MARK: - Обои

/// Фон ленты чата по теме. В тёмной теме обои притемняются,
/// чтобы пузыри и текст читались.
struct ChatWallpaper: View {
    var theme: ChatTheme
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        content
            .overlay {
                if scheme == .dark && hasColors {
                    Color.black.opacity(0.4)
                }
            }
            .ignoresSafeArea()
            .accessibilityHidden(true)
    }

    private var colors: [Color] { theme.wallpaperColors.map(Color.init(hex:)) }
    private var hasColors: Bool { theme.wallpaper != .system && !colors.isEmpty }

    @ViewBuilder
    private var content: some View {
        if !hasColors {
            ChatTheme.plainWallpaper
        } else {
            switch theme.wallpaper {
            case .system:
                ChatTheme.plainWallpaper
            case .solid:
                colors[0]
            case .gradient:
                LinearGradient(colors: colors.count > 1 ? colors : [colors[0], colors[0]], startPoint: .top, endPoint: .bottom)
            case .mesh:
                MeshGradient(width: 3, height: 3, points: Self.meshPoints, colors: Self.meshColors(colors))
            }
        }
    }

    private static let meshPoints: [SIMD2<Float>] = [
        SIMD2(0, 0), SIMD2(0.5, 0), SIMD2(1, 0),
        SIMD2(0, 0.45), SIMD2(0.6, 0.5), SIMD2(1, 0.4),
        SIMD2(0, 1), SIMD2(0.45, 1), SIMD2(1, 1),
    ]

    /// 9 узлов сетки из 1–3 цветов: углы и центр чередуются, чтобы пятна
    /// перетекали по диагонали, а не лежали полосами.
    static func meshColors(_ colors: [Color]) -> [Color] {
        let pattern = [0, 1, 2, 1, 0, 2, 2, 0, 1]
        return pattern.map { colors[$0 % colors.count] }
    }
}

// MARK: - Цвет ↔ hex

extension Color {
    /// `#rrggbb` в sRGB — для хранения цвета из ColorPicker.
    var hexString: String {
        let ui = UIColor(self)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        ui.getRed(&r, green: &g, blue: &b, alpha: &a)
        func byte(_ value: CGFloat) -> Int { Int((min(max(value, 0), 1) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", byte(r), byte(g), byte(b))
    }
}
