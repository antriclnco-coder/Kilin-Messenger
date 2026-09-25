import SwiftUI

/*
  Общие детали регистрации: логотип, который перелетает между экранами,
  индикатор шагов, каскадное появление, «встряска» при ошибке.
  Все эффекты с движением при «Уменьшении движения» сводятся к затуханию.
*/

extension EnvironmentValues {
    /// Пространство имён для «сквозного» логотипа на экранах входа.
    @Entry var onboardingNamespace: Namespace.ID? = nil
}

// MARK: - Логотип

/// Логотип Kilin на стекле. Между заставкой, входом и выбором имени —
/// один и тот же элемент: при смене экрана он перелетает на новое место.
struct KilinLogo: View {
    var size: CGFloat
    /// Смена значения — короткий «прыжок» значка.
    var bounce: Int = 0
    /// Мягкое «дыхание» (заставка, пока идёт загрузка).
    var breathing = false

    @Environment(\.onboardingNamespace) private var namespace
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Image(systemName: "bubble.left.and.bubble.right.fill")
            .resizable()
            .scaledToFit()
            .fontWeight(.semibold)
            .foregroundStyle(Color(.systemBackground))
            .symbolEffect(.bounce, value: bounce)
            .symbolEffect(.breathe, isActive: breathing && !reduceMotion)
            .padding(size * 0.24)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .glassEffect(.regular.tint(.primary), in: .rect(cornerRadius: size * 0.27))
            .matchedLogo(in: namespace)
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

private extension View {
    @ViewBuilder
    func matchedLogo(in namespace: Namespace.ID?) -> some View {
        if let namespace {
            matchedGeometryEffect(id: "kilin-logo", in: namespace)
        } else {
            self
        }
    }
}

// MARK: - Шаги

/// Шаги регистрации: аккаунт → имя → профиль.
struct OnboardingProgress: View {
    var step: Int
    static let count = 3

    var body: some View {
        HStack(spacing: 6) {
            ForEach(0..<Self.count, id: \.self) { index in
                Capsule()
                    .fill(index <= step ? Color.primary : Color.primary.opacity(0.18))
                    .frame(width: index == step ? 28 : 8, height: 8)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .glassEffect(.regular, in: .capsule)
        .animation(.spring(duration: 0.55, bounce: 0.35), value: step)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Шаг \(step + 1) из \(Self.count)")
    }
}

extension AnyTransition {
    /// Смена экрана регистрации: новый поднимается из глубины,
    /// старый уходит «сквозь» зрителя. Не зависит от направления —
    /// одинаково хорошо смотрится и вперёд, и при выходе назад.
    static func onboardingStep(reduceMotion: Bool) -> AnyTransition {
        guard !reduceMotion else { return .opacity }
        return .asymmetric(
            insertion: .modifier(
                active: StepDepth(opacity: 0, scale: 0.94, blur: 10, y: 28),
                identity: StepDepth()
            ),
            removal: .modifier(
                active: StepDepth(opacity: 0, scale: 1.05, blur: 10, y: -16),
                identity: StepDepth()
            )
        )
    }
}

private struct StepDepth: ViewModifier {
    var opacity: Double = 1
    var scale: CGFloat = 1
    var blur: CGFloat = 0
    var y: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .scaleEffect(scale)
            .blur(radius: blur)
            .offset(y: y)
            .opacity(opacity)
    }
}

// MARK: - Каскадное появление

extension View {
    /// Элемент экрана появляется с небольшой задержкой по порядку `index`:
    /// всплывает снизу, проявляется из размытия.
    func staggeredAppear(_ index: Int) -> some View {
        modifier(StaggeredAppear(index: index))
    }

    /// Короткая встряска по горизонтали при каждом изменении `trigger`.
    func shake(_ trigger: Int) -> some View {
        modifier(ShakeModifier(trigger: trigger))
    }

    /// Короткое «пружинное» увеличение при изменении значения.
    func popOnChange<Value: Equatable>(of value: Value) -> some View {
        modifier(PopOnChange(value: value))
    }
}

private struct StaggeredAppear: ViewModifier {
    var index: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var visible = false

    func body(content: Content) -> some View {
        content
            .opacity(visible ? 1 : 0)
            .offset(y: visible || reduceMotion ? 0 : 18)
            .blur(radius: visible || reduceMotion ? 0 : 6)
            .onAppear {
                guard !visible else { return }
                let animation: Animation = reduceMotion
                    ? .easeOut(duration: 0.25)
                    : .spring(duration: 0.6, bounce: 0.28).delay(0.12 + Double(index) * 0.07)
                withAnimation(animation) { visible = true }
            }
    }
}

private struct ShakeEffect: GeometryEffect {
    var travel: CGFloat = 8
    var shakes: CGFloat = 3
    var animatableData: CGFloat

    func effectValue(size: CGSize) -> ProjectionTransform {
        let x = travel * sin(animatableData * .pi * 2 * shakes)
        return ProjectionTransform(CGAffineTransform(translationX: x, y: 0))
    }
}

private struct ShakeModifier: ViewModifier {
    var trigger: Int
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .modifier(ShakeEffect(travel: reduceMotion ? 0 : 8, animatableData: CGFloat(trigger)))
            .animation(.linear(duration: 0.45), value: trigger)
    }
}

private struct PopOnChange<Value: Equatable>: ViewModifier {
    var value: Value
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let still = reduceMotion
        return content.keyframeAnimator(initialValue: CGFloat(1), trigger: value) { view, scale in
            view.scaleEffect(still ? 1 : scale)
        } keyframes: { _ in
            KeyframeTrack {
                SpringKeyframe(1.1, duration: 0.16)
                SpringKeyframe(1.0, duration: 0.45, spring: .bouncy)
            }
        }
    }
}

// MARK: - Кнопка

/// Подпись основной кнопки: текст и индикатор загрузки плавно сменяют друг
/// друга, а не прыгают; смена текста («Войти» ↔ «Создать аккаунт») — тоже.
struct PrimaryButtonLabel: View {
    var title: String
    var busy: Bool

    var body: some View {
        ZStack {
            Text(title)
                .fontWeight(.semibold)
                .contentTransition(.interpolate)
                .opacity(busy ? 0 : 1)
                .scaleEffect(busy ? 0.85 : 1)
            ProgressView()
                .tint(Color(.systemBackground))
                .opacity(busy ? 1 : 0)
                .scaleEffect(busy ? 1 : 0.5)
        }
        .foregroundStyle(Color(.systemBackground))
        .frame(maxWidth: .infinity)
        .animation(.snappy, value: busy)
        .animation(.snappy, value: title)
    }
}

// MARK: - Поле ввода

/// Поле на экранах входа: иконка слева, подсветка рамки в фокусе
/// и в «успешном» состоянии.
struct OnboardingField<Content: View>: View {
    var systemImage: String
    var focused: Bool
    var highlighted = false
    @ViewBuilder var content: Content

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: systemImage)
                .font(.body.weight(.medium))
                .foregroundStyle(focused ? Color.primary : Color.secondary)
                .symbolEffect(.bounce, value: focused)
                .frame(width: 22)
                .accessibilityHidden(true)
            content
        }
        .padding(16)
        .background(.background.opacity(0.8), in: .rect(cornerRadius: 16))
        .overlay {
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(Color.primary.opacity(highlighted ? 0.9 : (focused ? 0.35 : 0)), lineWidth: highlighted ? 1.5 : 1)
        }
        .scaleEffect(focused ? 1.015 : 1)
        .animation(.spring(duration: 0.35, bounce: 0.3), value: focused)
        .animation(.spring(duration: 0.35, bounce: 0.3), value: highlighted)
    }
}
