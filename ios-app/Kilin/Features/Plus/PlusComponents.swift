import SwiftUI

/// Фирменные цвета Kilin Plus — как у иконки приложения и аватара Kilin.
enum PlusStyle {
    static let blue = Color(uiColor: KilinAssistant.avatarColors.top)
    static let violet = Color(uiColor: KilinAssistant.avatarColors.bottom)

    static var gradient: LinearGradient {
        LinearGradient(colors: [blue, violet], startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

// MARK: Фон

/// Мягкий сине-фиолетовый фон экрана Plus (MeshGradient 3×3), медленно
/// «дышит». Контентный слой — не стекло. Reduce Motion — статичный.
struct PlusBackdrop: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 24, paused: reduceMotion)) { context in
            let t = reduceMotion ? 0 : context.date.timeIntervalSinceReferenceDate
            MeshGradient(
                width: 3,
                height: 3,
                points: Self.points(at: t),
                colors: scheme == .dark ? Self.darkColors : Self.lightColors
            )
        }
        .accessibilityHidden(true)
    }

    private static func points(at t: Double) -> [SIMD2<Float>] {
        let a = Float(sin(t / 4) * 0.08)
        let b = Float(cos(t / 5) * 0.08)
        return [
            SIMD2<Float>(0, 0), SIMD2<Float>(0.5 + a, 0), SIMD2<Float>(1, 0),
            SIMD2<Float>(0, 0.5 + b), SIMD2<Float>(0.5 - a, 0.5 + b), SIMD2<Float>(1, 0.5 - b),
            SIMD2<Float>(0, 1), SIMD2<Float>(0.5 + b, 1), SIMD2<Float>(1, 1),
        ]
    }

    private static func rgb(_ r: Double, _ g: Double, _ b: Double) -> Color {
        Color(red: r, green: g, blue: b)
    }

    private static let darkColors: [Color] = [
        rgb(0.02, 0.02, 0.07), rgb(0.08, 0.16, 0.42), rgb(0.03, 0.03, 0.09),
        rgb(0.26, 0.10, 0.52), rgb(0.05, 0.05, 0.14), rgb(0.07, 0.20, 0.55),
        rgb(0.02, 0.02, 0.06), rgb(0.18, 0.08, 0.40), rgb(0.03, 0.03, 0.08),
    ]

    private static let lightColors: [Color] = [
        rgb(0.94, 0.95, 1.00), rgb(0.80, 0.86, 1.00), rgb(0.96, 0.94, 1.00),
        rgb(0.86, 0.80, 1.00), rgb(0.97, 0.97, 1.00), rgb(0.78, 0.86, 1.00),
        rgb(0.95, 0.95, 1.00), rgb(0.88, 0.82, 1.00), rgb(0.97, 0.96, 1.00),
    ]
}

// MARK: Эмблема

/// Эмблема Plus: светящийся шар с искрами, вокруг вращается кольцо.
/// Всё рисуется кодом; при Reduce Motion — неподвижная картинка.
struct PlusMark: View {
    var size: CGFloat = 96

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private struct Spark {
        var x: CGFloat
        var y: CGFloat
        var scale: CGFloat
        var phase: Double
    }

    private static let sparks: [Spark] = [
        Spark(x: -0.62, y: -0.38, scale: 0.16, phase: 0),
        Spark(x: 0.66, y: -0.50, scale: 0.12, phase: 1.7),
        Spark(x: 0.58, y: 0.50, scale: 0.10, phase: 3.1),
        Spark(x: -0.55, y: 0.55, scale: 0.13, phase: 4.4),
    ]

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 30, paused: reduceMotion)) { context in
            let t = reduceMotion ? 0 : context.date.timeIntervalSinceReferenceDate
            ZStack {
                Circle()
                    .fill(PlusStyle.gradient)
                    .frame(width: size, height: size)
                    .blur(radius: size * 0.3)
                    .opacity(0.5 + 0.12 * sin(t * 1.3))
                Circle()
                    .strokeBorder(ring, lineWidth: size * 0.04)
                    .frame(width: size * 1.2, height: size * 1.2)
                    .rotationEffect(.degrees((t * 22).truncatingRemainder(dividingBy: 360)))
                core
                ForEach(Self.sparks.indices, id: \.self) { index in
                    spark(Self.sparks[index], t: t)
                }
            }
            .frame(width: size * 1.6, height: size * 1.6)
        }
        .accessibilityHidden(true)
    }

    private var ring: AngularGradient {
        AngularGradient(
            colors: [PlusStyle.blue, PlusStyle.violet, .white.opacity(0.9), PlusStyle.blue],
            center: .center
        )
    }

    private var core: some View {
        ZStack {
            Circle().fill(PlusStyle.gradient)
            Circle().fill(
                LinearGradient(colors: [.white.opacity(0.35), .clear], startPoint: .topLeading, endPoint: .center)
            )
            Image(systemName: "sparkles")
                .font(.system(size: size * 0.42, weight: .semibold))
                .foregroundStyle(.white)
                .symbolEffect(.breathe, isActive: !reduceMotion)
        }
        .frame(width: size, height: size)
        .overlay(alignment: .bottomTrailing) { plusBadge }
        .shadow(color: PlusStyle.violet.opacity(0.45), radius: size * 0.2, y: size * 0.08)
    }

    private var plusBadge: some View {
        Image(systemName: "plus")
            .font(.system(size: size * 0.16, weight: .heavy))
            .foregroundStyle(PlusStyle.violet)
            .frame(width: size * 0.3, height: size * 0.3)
            .background(.white, in: .circle)
            .overlay(Circle().strokeBorder(PlusStyle.blue.opacity(0.25), lineWidth: 1))
            .offset(x: size * 0.03, y: size * 0.03)
    }

    private func spark(_ spark: Spark, t: Double) -> some View {
        let twinkle = 0.55 + 0.45 * sin(t * 1.8 + spark.phase)
        return Image(systemName: "sparkle")
            .font(.system(size: size * spark.scale, weight: .bold))
            .foregroundStyle(PlusStyle.violet.opacity(twinkle))
            .shadow(color: PlusStyle.blue.opacity(0.6), radius: 4)
            .scaleEffect(0.8 + 0.2 * twinkle)
            .offset(x: size * spark.x, y: size * spark.y)
    }
}

// MARK: Баннер в настройках

/// Карточка «Kilin Plus» вверху настроек: градиент, значок, чип «Скоро»
/// (или «Активен»). Один раз проходит блик.
struct PlusBanner: View {
    var subtitle: String
    /// Покупка закрыта — вместо шеврона-приглашения чип «Скоро».
    var soon: Bool
    var active: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var sweep = false

    private static let corner: CGFloat = 22

    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: "sparkles")
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 44, height: 44)
                .background(.white.opacity(0.2), in: .circle)
                .overlay(Circle().strokeBorder(.white.opacity(0.35), lineWidth: 1))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("Kilin Plus")
                    .font(.headline)
                    .foregroundStyle(.white)
                Text(subtitle)
                    .font(.subheadline)
                    .foregroundStyle(.white.opacity(0.85))
                    .lineLimit(2)
            }
            Spacer(minLength: 8)
            if active {
                chip("Активен", systemImage: "checkmark")
            } else if soon {
                chip("Скоро", systemImage: "clock")
            }
            Image(systemName: "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.white.opacity(0.7))
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 14)
        .background(PlusStyle.gradient, in: .rect(cornerRadius: Self.corner))
        .overlay {
            RoundedRectangle(cornerRadius: Self.corner, style: .continuous)
                .fill(LinearGradient(colors: [.white.opacity(0.22), .clear], startPoint: .topLeading, endPoint: .center))
                .allowsHitTesting(false)
        }
        .overlay {
            GeometryReader { proxy in
                LinearGradient(colors: [.clear, .white.opacity(0.3), .clear], startPoint: .leading, endPoint: .trailing)
                    .frame(width: 80)
                    .rotationEffect(.degrees(18))
                    .offset(x: sweep ? proxy.size.width + 80 : -160)
            }
            .clipShape(.rect(cornerRadius: Self.corner))
            .allowsHitTesting(false)
        }
        .overlay(RoundedRectangle(cornerRadius: Self.corner, style: .continuous).strokeBorder(.white.opacity(0.25), lineWidth: 1))
        .shadow(color: PlusStyle.violet.opacity(0.3), radius: 12, y: 6)
        .contentShape(.rect(cornerRadius: Self.corner))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Kilin Plus. \(subtitle). \(active ? "Активен" : soon ? "Скоро" : "")")
        .accessibilityAddTraits(.isButton)
        .onAppear {
            guard !reduceMotion, !sweep else { return }
            withAnimation(.easeInOut(duration: 1.4).delay(0.6)) { sweep = true }
        }
    }

    private func chip(_ title: String, systemImage: String) -> some View {
        Label(title, systemImage: systemImage)
            .font(.caption.weight(.semibold))
            .foregroundStyle(.white)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(.white.opacity(0.22), in: .capsule)
    }
}

// MARK: Возможности и сравнение

/// Одна возможность Plus: значок на градиенте, название, пояснение.
struct PlusFeatureRow: View {
    var feature: PlanFeature

    @ScaledMetric(relativeTo: .body) private var badge: CGFloat = 40

    var body: some View {
        HStack(alignment: .top, spacing: 14) {
            Image(systemName: feature.icon)
                .font(.system(size: badge * 0.46, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: badge, height: badge)
                .background(PlusStyle.gradient, in: .rect(cornerRadius: badge * 0.3))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(feature.title)
                    .font(.headline)
                Text(feature.text)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(.regularMaterial, in: .rect(cornerRadius: 20))
        .accessibilityElement(children: .combine)
    }
}

/// Сравнение «Бесплатный» и «Plus»: галочка, прочерк или короткий текст.
struct PlusCompareTable: View {
    var rows: [PlanCompareRow]
    var freeName: String

    private static let column: CGFloat = 88

    var body: some View {
        VStack(spacing: 0) {
            header
            ForEach(rows) { row in
                Divider().padding(.leading, 14)
                line(row)
            }
        }
        .background(.regularMaterial, in: .rect(cornerRadius: 20))
    }

    private var header: some View {
        HStack(spacing: 8) {
            Spacer(minLength: 0)
            Text(freeName)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .frame(width: Self.column)
            Text("Plus")
                .font(.caption.weight(.bold))
                .foregroundStyle(.white)
                .padding(.vertical, 4)
                .frame(width: Self.column)
                .background(PlusStyle.gradient, in: .capsule)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .accessibilityHidden(true)
    }

    private func line(_ row: PlanCompareRow) -> some View {
        HStack(spacing: 8) {
            Text(row.title)
                .font(.subheadline)
                .frame(maxWidth: .infinity, alignment: .leading)
            cell(row.free, plus: false)
                .frame(width: Self.column)
            cell(row.plus, plus: true)
                .frame(width: Self.column)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(row.title): бесплатный — \(spoken(row.free)), Plus — \(spoken(row.plus))")
    }

    @ViewBuilder
    private func cell(_ value: String, plus: Bool) -> some View {
        switch value {
        case "yes":
            if plus {
                Image(systemName: "checkmark")
                    .font(.caption.weight(.heavy))
                    .foregroundStyle(.white)
                    .frame(width: 22, height: 22)
                    .background(PlusStyle.gradient, in: .circle)
            } else {
                Image(systemName: "checkmark")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
        case "no":
            Image(systemName: "minus")
                .font(.subheadline)
                .foregroundStyle(.tertiary)
        default:
            Text(value)
                .font(.caption.weight(plus ? .semibold : .regular))
                .foregroundStyle(plus ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary))
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .minimumScaleFactor(0.8)
        }
    }

    private func spoken(_ value: String) -> String {
        switch value {
        case "yes": "есть"
        case "no": "нет"
        default: value
        }
    }
}
