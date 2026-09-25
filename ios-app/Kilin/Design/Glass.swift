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
struct KilinBackdrop: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: reduceMotion)) { context in
            let t = reduceMotion ? 0 : context.date.timeIntervalSinceReferenceDate
            let wobble = Float(sin(t / 3) * 0.12)
            MeshGradient(
                width: 3,
                height: 3,
                points: [
                    [0, 0], [0.5, 0], [1, 0],
                    [0, 0.5], [0.5 + wobble, 0.5 - wobble], [1, 0.5],
                    [0, 1], [0.5, 1], [1, 1],
                ],
                colors: meshColors
            )
            .ignoresSafeArea()
        }
    }

    private var meshColors: [Color] {
        let base: [String] = ["#667eea", "#4facfe", "#764ba2", "#43e97b", "#2563eb", "#f093fb", "#30cfd0", "#7c3aed", "#fa709a"]
        return base.map { Color(hex: $0).opacity(scheme == .dark ? 0.55 : 0.35) }
    }
}
