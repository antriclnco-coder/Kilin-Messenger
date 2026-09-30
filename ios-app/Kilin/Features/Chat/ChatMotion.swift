import SwiftUI
import Foundation

/// Единое «движение» экрана чата: все кривые и числа в одном месте, чтобы
/// прокрутка, переходы и жесты ощущались одинаково мягко.
///
/// Правила: пружины без отскока там, где движется сама лента (отскок её
/// раскачивает); отскок — только у мелких объектов (значок ответа, кнопки).
/// Длительность прокрутки растёт с расстоянием — короткий путь не «тянется»,
/// длинный не «пролетает» за долю секунды.
enum ChatMotion {
    /// Ближе этого расстояния до низа лента считается «у низа».
    static let nearBottom: CGFloat = 140
    /// Дальше этого — «не у низа». Между ними состояние не меняется: на границе
    /// кнопка «вниз» не мигает.
    static let farFromBottom: CGFloat = 190

    /// Прокрутка ленты на `distance` pt: от 0,32 до 0,8 с.
    static func scrollDuration(distance: CGFloat) -> Double {
        let d = Double(max(0, distance))
        return min(0.8, 0.32 + d / 7000)
    }

    /// Плавная прокрутка на `distance` pt; при «Уменьшении движения» — короткое затухание.
    static func scroll(distance: CGFloat, reduceMotion: Bool = false) -> Animation {
        reduceMotion ? .easeInOut(duration: 0.2) : .smooth(duration: scrollDuration(distance: distance))
    }

    /// Доводка после основной прокрутки: ленивая лента уточняет высоты строк
    /// по пути, и конец получается чуть мимо.
    static let settle = Animation.smooth(duration: 0.28)

    /// Переход к сообщению (поиск, закреп, цитата).
    static let jump = Animation.smooth(duration: 0.5)
    /// Сколько ждать завершения `jump`, прежде чем доводить (мс).
    static let jumpWait = 540

    /// Кнопка «вниз» появляется и исчезает.
    static let button = Animation.smooth(duration: 0.28)

    /// Возврат пузыря после свайпа «ответить»: короткая пружина с едва заметным отскоком.
    static let swipeRelease = Animation.spring(duration: 0.36, bounce: 0.12)
    /// «Щелчок» значка ответа, когда порог пройден.
    static let swipeIcon = Animation.spring(duration: 0.3, bounce: 0.35)

    /// Смещение пузыря при свайпе: до порога — за пальцем один в один, дальше
    /// тянется всё туже и упирается в потолок (`limit` сверх порога), как резинка.
    /// Без излома: скорость на пороге не меняется скачком.
    static func rubberBand(pull: CGFloat, threshold: CGFloat, limit: CGFloat) -> CGFloat {
        guard pull > 0 else { return 0 }
        guard pull > threshold else { return pull }
        let over = pull - threshold
        return threshold + limit * (1 - exp(-over / limit))
    }
}

/// Расстояние до низа ленты — для выбора длительности прокрутки. Обычный
/// класс, не `@Observable` и не `@State`-значение: обновляется на каждом кадре
/// прокрутки, и экран от этого перерисовываться не должен.
@MainActor
final class FeedMetrics {
    var distanceToBottom: CGFloat = 0
}
