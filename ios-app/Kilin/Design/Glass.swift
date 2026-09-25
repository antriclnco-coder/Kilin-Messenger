import SwiftUI

/*
  Liquid Glass по правилам Apple (HIG «Materials»):
  стекло — только у навигационного слоя (бары, плавающие кнопки, панель
  ввода, листы). Контент — лента, пузыри, списки — без стекла.
  Соседние стеклянные элементы — внутри одного GlassEffectContainer.
*/

/// Круглая стеклянная кнопка-иконка для плавающих элементов управления.
struct GlassIconButton: View {
    var systemImage: String
    var label: String
    var size: CGFloat = 44
    var tint: Color? = nil
    var prominent: Bool = false
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.system(size: size * 0.4, weight: .semibold))
                .frame(width: size, height: size)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(prominent ? Color.white : Color.primary)
        .glassEffect(glass, in: .circle)
        .accessibilityLabel(label)
    }

    private var glass: Glass {
        if prominent, let tint { return Glass.regular.tint(tint).interactive() }
        if let tint { return Glass.regular.tint(tint.opacity(0.35)).interactive() }
        return Glass.regular.interactive()
    }
}

/// Капсула-плашка на стекле (например, «Ответ на…» над полем ввода).
struct GlassBanner<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        content
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
    }
}

/// Мягкий анимированный фон экранов входа — контентный слой, не стекло.
/// Каждый шаг регистрации (`step`) сдвигает светлые пятна градиента:
/// фон один на все шаги и плавно перетекает вслед за сменой экрана.
struct KilinBackdrop: View {
    var step: Int

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme

    // Переход между шагами считаем сами: внутри TimelineView кадр
    // перерисовывается постоянно и обычная анимация сбрасывалась бы.
    @State private var from: Double
    @State private var to: Double
    @State private var changedAt = Date.distantPast

    private static let shiftDuration: TimeInterval = 1.4

    init(step: Int = 0) {
        self.step = step
        _from = State(initialValue: Double(step))
        _to = State(initialValue: Double(step))
    }

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: reduceMotion)) { context in
            let t = reduceMotion ? 0 : context.date.timeIntervalSinceReferenceDate
            let wobble = Float(sin(t / 3) * 0.12)
            let s = reduceMotion ? Float(step) : Float(shift(at: context.date))
            MeshGradient(
                width: 3,
                height: 3,
                points: Self.points(wobble: wobble, shift: s),
                colors: meshColors
            )
            .ignoresSafeArea()
        }
        .onChange(of: step) { _, newStep in
            let now = Date()
            from = shift(at: now)
            to = Double(newStep)
            changedAt = now
        }
    }

    /// Текущее смещение: от прежнего шага к новому с плавным торможением.
    private func shift(at date: Date) -> Double {
        let progress = min(1, max(0, date.timeIntervalSince(changedAt) / Self.shiftDuration))
        let eased = 1 - pow(1 - progress, 3)
        return from + (to - from) * eased
    }

    private static func points(wobble: Float, shift s: Float) -> [SIMD2<Float>] {
        let top: Float = 0.5 + 0.2 * sin(s * 1.1)
        let bottom: Float = 0.5 - 0.2 * sin(s * 0.9)
        let left: Float = 0.5 + 0.15 * sin(s * 0.8)
        let right: Float = 0.5 - 0.15 * sin(s * 1.4)
        let centerX: Float = 0.5 + wobble + 0.16 * sin(s * 1.9)
        let centerY: Float = 0.5 - wobble - 0.12 * sin(s * 1.3)
        return [
            SIMD2<Float>(0, 0), SIMD2<Float>(top, 0), SIMD2<Float>(1, 0),
            SIMD2<Float>(0, left), SIMD2<Float>(centerX, centerY), SIMD2<Float>(1, right),
            SIMD2<Float>(0, 1), SIMD2<Float>(bottom, 1), SIMD2<Float>(1, 1),
        ]
    }

    /// Монохромный фон входа: мягкие оттенки серого, в тёмной теме — почти чёрный.
    private var meshColors: [Color] {
        let light: [Double] = [1.00, 0.93, 0.97, 0.90, 0.99, 0.88, 0.95, 0.91, 1.00]
        let dark: [Double] = [0.00, 0.10, 0.04, 0.13, 0.02, 0.16, 0.06, 0.11, 0.00]
        return (scheme == .dark ? dark : light).map { Color(white: $0) }
    }
}
