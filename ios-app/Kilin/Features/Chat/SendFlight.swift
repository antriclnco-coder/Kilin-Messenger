import SwiftUI

// Анимация отправки своего сообщения. Всё — только отрисовка (offset, scale,
// opacity): раскладка ленты меняется сразу, как раньше, и якорь прокрутки
// (`defaultScrollAnchor(.bottom, for: .sizeChanges)`) держит низ сам. Поэтому
// ни анимированной вставки строки, ни анимированной прокрутки здесь нет —
// от них лента тряслась.
//
// Раскадровка (t — от нажатия):
//  0 мс    лёгкий отклик; стрелка на кнопке делает замах вниз и сжимается;
//          пузырь появляется в центре кнопки — в 0,3 размера, прозрачный;
//          строки ленты подвинулись вверх на высоту нового пузыря, но
//          нарисованы на прежнем месте (`FeedLift`).
//  ~70 мс  стрелка вылетает вверх и гаснет; пузырь уже почти непрозрачен
//          и растёт, поднимаясь из-под стекла панели ввода к своему месту.
//  ~260 мс кнопка «Отправить» перетекает в микрофон (если поле пустое);
//          строки ленты плавно доезжают вверх вместе с пузырём.
//  ~450 мс пузырь садится на место с маленьким перелётом и отскоком.

/// Своё сообщение, только что отправленное с панели ввода.
struct SendLaunch: Equatable {
    /// id строки ленты: у своего сообщения — локальный, он не меняется
    /// и после ответа сервера.
    var rowId: String
    /// Альбом летит одной строкой — первым фото.
    var albumId: String?
    /// Центр кнопки «Отправить» в координатах окна.
    var origin: CGPoint
    var date: Date

    /// Ленивая лента пересоздаёт строки при прокрутке — второй раз пузырь
    /// не летит: полёт только у строки, появившейся сразу после отправки.
    var isFresh: Bool { date.timeIntervalSinceNow > -1.5 }
}

/// Пузырь вылетает из кнопки «Отправить»: растёт из её центра, поднимается
/// на своё место в ленте и садится с лёгким отскоком.
struct SendFlight: ViewModifier {
    /// Полёт начинается от этой точки; nil — строка на месте.
    @State private var origin: CGPoint?
    /// 0 — пузырь в кнопке, 1 — на месте (пружина чуть перелетает за 1).
    @State private var progress: Double
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(launch: SendLaunch?) {
        // Состояние задаётся один раз — когда строка появилась. Новые отправки
        // не сбивают полёт уже летящего пузыря.
        let origin = launch.flatMap { $0.isFresh ? $0.origin : nil }
        _origin = State(initialValue: origin)
        _progress = State(initialValue: origin == nil ? 1 : 0)
    }

    func body(content: Content) -> some View {
        content
            .visualEffect { [origin, progress] effect, geometry in
                // Нижний правый угол пузыря (он же угол строки: свои сообщения
                // прижаты вправо) едет от центра кнопки к своему месту. Место
                // берётся из текущей раскладки, поэтому пузырь не теряет цель,
                // пока панель ввода уменьшается и лента держится у низа.
                let rest = 1 - progress
                var shift = CGSize.zero
                if let origin {
                    let frame = geometry.frame(in: .global)
                    shift = CGSize(width: (origin.x - frame.maxX) * rest, height: (origin.y - frame.maxY) * rest)
                }
                return effect
                    .scaleEffect(0.3 + 0.7 * progress, anchor: .bottomTrailing)
                    .offset(x: shift.width, y: shift.height)
                    // Пружина быстрая в начале — пузырь проявляется за первые
                    // ~100 мс, пока ещё под стеклом панели ввода.
                    .opacity(min(1, max(0, progress)))
            }
            .onAppear {
                guard progress < 1 else { return }
                if reduceMotion {
                    // Без движения: пузырь на месте, только проявляется.
                    origin = nil
                    withAnimation(.easeOut(duration: 0.2)) { progress = 1 }
                } else {
                    withAnimation(Self.flight) { progress = 1 }
                }
            }
    }

    /// Та же длительность, что у `FeedLift`, — пузырь и лента приходят вместе.
    /// Небольшой отскок — «посадка»; у ленты его нет.
    static let flight = Animation.spring(duration: 0.45, bounce: 0.2)
}

/// Чужое сообщение, пришедшее в открытый чат, проявляется и слегка «всплывает» на своё место.
/// Как и у `SendFlight`, это только отрисовка: раскладку ленты и прокрутку не трогает.
struct IncomingArrival: ViewModifier {
    @State private var progress: Double
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// `arrivedAt` — когда сообщение пришло (`ChatStore.arrivals`); nil — оно уже было в ленте.
    /// Ленивая лента пересоздаёт строки при прокрутке — повторно анимация идёт, только пока
    /// сообщение «свежее».
    init(arrivedAt: Date?) {
        let isFresh = arrivedAt.map { $0.timeIntervalSinceNow > -1.5 } ?? false
        _progress = State(initialValue: isFresh ? 0 : 1)
    }

    func body(content: Content) -> some View {
        content
            .visualEffect { [progress, reduceMotion] effect, _ in
                effect
                    .opacity(progress)
                    .scaleEffect(reduceMotion ? 1 : 0.94 + 0.06 * progress, anchor: .bottomLeading)
                    .offset(y: reduceMotion ? 0 : 14 * (1 - progress))
            }
            .onAppear {
                guard progress < 1 else { return }
                // Та же длительность, что у `FeedLift` и `SendFlight.flight`: пузырь и лента приходят вместе.
                withAnimation(reduceMotion ? .easeOut(duration: 0.2) : .smooth(duration: 0.45)) { progress = 1 }
            }
    }
}

/// Строки ленты, подвинувшиеся вверх на высоту нового пузыря, не прыгают,
/// а доезжают: сначала рисуются на прежнем месте, затем плавно поднимаются.
struct FeedLift: ViewModifier {
    /// Высота, на которую выросла лента, и номер отправки (запускает анимацию).
    struct Pulse: Equatable {
        var height: CGFloat = 0
        var token = 0
    }

    var pulse: Pulse
    /// У летящего пузыря — своё движение (`SendFlight`).
    var isActive = true
    /// Для заголовка дня: прилипший к верху заголовок не двигается — он и так
    /// на месте. Значение — верх видимой области ленты.
    var pinnedEdge: CGFloat?

    func body(content: Content) -> some View {
        let edge = pinnedEdge
        return content.keyframeAnimator(initialValue: CGFloat.zero, trigger: pulse.token) { view, lift in
            view.visualEffect { effect, geometry in
                let pinned = edge.map { geometry.frame(in: .scrollView).minY <= $0 + 4 } ?? false
                return effect.offset(y: pinned ? 0 : lift)
            }
        } keyframes: { _ in
            KeyframeTrack {
                MoveKeyframe(isActive ? pulse.height : 0)
                SpringKeyframe(0, duration: 0.45, spring: .smooth(duration: 0.45))
            }
        }
    }
}

/// Стрелка на кнопке «Отправить»: замах, выстрел вверх, новая стрелка снизу.
struct SendArrowPose {
    var y: CGFloat = 0
    var scale: CGFloat = 1
    var opacity: Double = 1
}

extension View {
    /// Стрелка «выстреливает» при каждом изменении `trigger`.
    func sendArrowLaunch(trigger: Int, isEnabled: Bool) -> some View {
        keyframeAnimator(initialValue: SendArrowPose(), trigger: trigger) { view, pose in
            view
                .scaleEffect(isEnabled ? pose.scale : 1)
                .offset(y: isEnabled ? pose.y : 0)
                .opacity(isEnabled ? pose.opacity : 1)
        } keyframes: { _ in
            KeyframeTrack(\.y) {
                CubicKeyframe(3, duration: 0.07)        // замах вниз
                CubicKeyframe(-22, duration: 0.15)      // выстрел вверх
                LinearKeyframe(10, duration: 0.02)      // невидимой — под кнопку
                // Возврат — кубической кривой, а не пружиной: пружина за
                // отведённое время не успевала дойти до нуля, и стрелка так и
                // оставалась ниже центра. Последний кадр каждой дорожки —
                // ровно состояние покоя (y 0, масштаб 1, непрозрачность 1).
                CubicKeyframe(0, duration: 0.22)
                LinearKeyframe(0, duration: 0.05)
            }
            KeyframeTrack(\.scale) {
                CubicKeyframe(0.8, duration: 0.07)
                CubicKeyframe(1, duration: 0.15)
                LinearKeyframe(1, duration: 0.29)
            }
            KeyframeTrack(\.opacity) {
                LinearKeyframe(1, duration: 0.1)
                LinearKeyframe(0, duration: 0.12)
                LinearKeyframe(0, duration: 0.04)
                LinearKeyframe(1, duration: 0.15)
                LinearKeyframe(1, duration: 0.1)
            }
        }
    }
}
