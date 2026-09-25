import SwiftUI
import UIKit

/// Свайп по сообщению влево — «ответить».
///
/// Раньше это был `DragGesture` через `simultaneousGesture`: он срабатывал
/// вместе с прокруткой ленты, и при наклонном движении пальца лента
/// дёргалась, а пузырь уезжал вбок. UIKit-распознаватель начинается, только
/// если палец пошёл влево заметно быстрее, чем вверх или вниз, — вертикальная
/// прокрутка и долгое нажатие (меню сообщения) его не запускают.
struct SwipeToReplyGesture: UIGestureRecognizerRepresentable {
    var isEnabled: Bool
    /// Смещение пальца по горизонтали (≤ 0) во время свайпа.
    var onChange: (CGFloat) -> Void
    /// Свайп закончился; 0 — если его прервала система.
    var onEnd: (CGFloat) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
        Coordinator()
    }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        return pan
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
        recognizer.isEnabled = isEnabled
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        let dx = min(0, recognizer.translation(in: recognizer.view).x)
        switch recognizer.state {
        case .began, .changed:
            onChange(dx)
        case .ended:
            onEnd(dx)
        case .cancelled, .failed:
            onEnd(0)
        default:
            break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let pan = gestureRecognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view)
            return velocity.x < 0 && abs(velocity.x) > abs(velocity.y) * 1.5
        }
    }
}
