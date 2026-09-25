import UIKit

/// Иконки вкладок «Контакты», «Звонки», «Чаты», нарисованные кодом.
///
/// Системный таб-бар не проигрывает `symbolEffect` на иконках вкладок,
/// поэтому анимация — это смена готовых кадров: каждый кадр рисуется
/// заранее в `UIImage` (шаблон — цвет даёт сама система: акцент у выбранной,
/// серый у остальных). Невыбранная вкладка — контур, выбранная — заливка.
///
/// Геометрия — на сетке 24×24 (как SVG-иконки настроек, линия 1.8),
/// ось y вниз. Кривые времени — затухающие синусоиды: движение начинается
/// и заканчивается в покое, поэтому последний кадр совпадает с залитой иконкой.
enum TabGlyph: CaseIterable, Hashable, Sendable {
    case contacts, calls, chats

    init?(_ tab: MainTab) {
        switch tab {
        case .contacts: self = .contacts
        case .calls: self = .calls
        case .chats: self = .chats
        case .profile: return nil
        }
    }

    var tab: MainTab {
        switch self {
        case .contacts: .contacts
        case .calls: .calls
        case .chats: .chats
        }
    }

    /// Длительность анимации при выборе вкладки, секунды.
    var duration: Double {
        switch self {
        case .contacts: 0.6
        case .calls: 0.72
        case .chats: 0.6
        }
    }

    /// Положение деталей иконки в момент `time` от начала анимации.
    func pose(at time: Double) -> TabGlyphPose {
        let t = time
        var pose = TabGlyphPose()
        switch self {
        case .contacts:
            // Круг сжимается и пружинит, человечек подпрыгивает чуть позже.
            pose.scale = 1 - 0.16 * TabMotion.damped(t, frequency: 2.0, decay: 0.2)
            pose.head = -1.6 * TabMotion.damped(t - 0.05, frequency: 2.2, decay: 0.2)
            pose.body = -0.7 * TabMotion.damped(t - 0.05, frequency: 2.2, decay: 0.2)
        case .calls:
            // Трубка «звонит»: качается и расходятся две волны.
            pose.angle = -16 * TabMotion.damped(t, frequency: 3.4, decay: 0.25)
            pose.scale = 1 - 0.08 * TabMotion.damped(t, frequency: 1.7, decay: 0.18)
            pose.waves = (0..<2).map { i in
                let u = t - 0.06 - 0.1 * Double(i)
                guard u > 0 else { return TabGlyphPose.Wave(sweep: 0, alpha: 0) }
                return TabGlyphPose.Wave(
                    sweep: TabMotion.easeOut(u / 0.22),
                    alpha: TabMotion.clamp01(u / 0.06) * TabMotion.clamp01((0.68 - t) / 0.16)
                )
            }
        case .chats:
            // Передний пузырь «выскакивает», задний отвечает с задержкой,
            // внутри мелькают три точки «печатает».
            pose.front = 1 - 0.15 * TabMotion.damped(t, frequency: 2.1, decay: 0.2)
            pose.back = 1 - 0.12 * TabMotion.damped(t - 0.09, frequency: 2.1, decay: 0.2)
            pose.dots = (0..<3).map { i in TabMotion.bump(t - 0.1 - 0.07 * Double(i), length: 0.3) }
        }
        return pose
    }

    /// Рисует иконку в контексте с сеткой 24×24. `pose == nil` — покой.
    func draw(in ctx: CGContext, filled: Bool, pose: TabGlyphPose?) {
        let pose = pose ?? TabGlyphPose()
        ctx.setLineWidth(Grid.stroke)
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)
        switch self {
        case .contacts: Self.drawContacts(ctx, filled: filled, pose: pose)
        case .calls: Self.drawCalls(ctx, filled: filled, pose: pose)
        case .chats: Self.drawChats(ctx, filled: filled, pose: pose)
        }
    }
}

/// Положение деталей иконки; значения по умолчанию — покой.
struct TabGlyphPose: Equatable {
    struct Wave: Equatable {
        var sweep: Double
        var alpha: Double
    }

    /// Масштаб всей иконки (контакты, звонки).
    var scale: Double = 1
    /// Поворот трубки, градусы.
    var angle: Double = 0
    /// Сдвиг головы и плеч человечка по вертикали, единицы сетки.
    var head: Double = 0
    var body: Double = 0
    /// Волны звонка.
    var waves: [Wave] = []
    /// Масштаб переднего и заднего пузыря.
    var front: Double = 1
    var back: Double = 1
    /// Точки «печатает» (0 — нет точки, 1 — полный размер).
    var dots: [Double] = []
}

/// Кривые времени для анимаций таб-бара.
enum TabMotion {
    /// Затухающая синусоида: 0 в начале, колебание, затухание к 0.
    static func damped(_ t: Double, frequency: Double, decay: Double) -> Double {
        guard t > 0 else { return 0 }
        return exp(-t / decay) * sin(2 * .pi * frequency * t)
    }

    /// Горбик 0 → 1 → 0 длиной `length`.
    static func bump(_ t: Double, length: Double) -> Double {
        guard t > 0, t < length else { return 0 }
        return sin(.pi * t / length)
    }

    static func easeOut(_ x: Double) -> Double {
        1 - pow(1 - clamp01(x), 3)
    }

    static func clamp01(_ x: Double) -> Double {
        min(max(x, 0), 1)
    }

    /// Аватарка в пузырьке «Профиль» нажимается и отпружинивает.
    /// Больше 1 не растёт — иначе круг обрежется краями картинки.
    static func avatarScale(at t: Double) -> Double {
        min(1, 1 - 0.14 * damped(t, frequency: 2.0, decay: 0.16))
    }

    static let avatarDuration = 0.45
}

// MARK: - Рисование

private enum Grid {
    static let stroke: CGFloat = 1.8

    static func radians(_ degrees: Double) -> CGFloat { CGFloat(degrees * .pi / 180) }

    /// Кубические куски дуги единичной окружности от `a0` до `a1` (радианы, в любую сторону).
    static func unitArc(from a0: CGFloat, to a1: CGFloat) -> [(c1: CGPoint, c2: CGPoint, end: CGPoint)] {
        let count = max(1, Int((abs(a1 - a0) / (.pi / 2) - 1e-9).rounded(.up)))
        let step = (a1 - a0) / CGFloat(count)
        let k = 4 / 3 * tan(step / 4)
        return (0..<count).map { i -> (c1: CGPoint, c2: CGPoint, end: CGPoint) in
            let t0 = a0 + CGFloat(i) * step
            let t1 = t0 + step
            return (
                CGPoint(x: cos(t0) - k * sin(t0), y: sin(t0) + k * cos(t0)),
                CGPoint(x: cos(t1) + k * sin(t1), y: sin(t1) - k * cos(t1)),
                CGPoint(x: cos(t1), y: sin(t1))
            )
        }
    }

    static func circle(_ ctx: CGContext, x: CGFloat, y: CGFloat, r: CGFloat) {
        ctx.addEllipse(in: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r))
    }

    /// Масштаб вокруг точки.
    static func scale(_ ctx: CGContext, _ s: Double, around x: CGFloat, _ y: CGFloat) {
        ctx.translateBy(x: x, y: y)
        ctx.scaleBy(x: CGFloat(s), y: CGFloat(s))
        ctx.translateBy(x: -x, y: -y)
    }
}

private extension TabGlyph {
    // MARK: Контакты — человечек в круге

    static let ring: CGFloat = 9.2

    /// Плечи: две кубические кривые, точки — начало, (c1, c2, конец) × 2.
    static func addShoulders(_ ctx: CGContext, _ p: [CGFloat], dy: CGFloat) {
        ctx.move(to: CGPoint(x: p[0], y: p[1] + dy))
        ctx.addCurve(to: CGPoint(x: p[6], y: p[7] + dy),
                     control1: CGPoint(x: p[2], y: p[3] + dy),
                     control2: CGPoint(x: p[4], y: p[5] + dy))
        ctx.addCurve(to: CGPoint(x: p[12], y: p[13] + dy),
                     control1: CGPoint(x: p[8], y: p[9] + dy),
                     control2: CGPoint(x: p[10], y: p[11] + dy))
    }

    static func drawContacts(_ ctx: CGContext, filled: Bool, pose: TabGlyphPose) {
        ctx.saveGState()
        Grid.scale(ctx, pose.scale, around: 12, 12)
        let head = CGFloat(pose.head)
        let body = CGFloat(pose.body)
        if filled {
            Grid.circle(ctx, x: 12, y: 12, r: ring + Grid.stroke / 2)
            ctx.fillPath()
            // Человечек вырезан из круга; по краю остаётся кольцо.
            Grid.circle(ctx, x: 12, y: 12, r: ring - Grid.stroke / 2)
            ctx.clip()
            ctx.setBlendMode(.destinationOut)
            Grid.circle(ctx, x: 12, y: 9.1 + head, r: 3.7)
            ctx.fillPath()
            addShoulders(ctx, [4.4, 19.8, 6.2, 16.4, 8.9, 14.7, 12, 14.7, 15.1, 14.7, 17.8, 16.4, 19.6, 19.8], dy: body)
            ctx.addLine(to: CGPoint(x: 24, y: 30))
            ctx.addLine(to: CGPoint(x: 0, y: 30))
            ctx.closePath()
            ctx.fillPath()
        } else {
            Grid.circle(ctx, x: 12, y: 12, r: ring)
            ctx.strokePath()
            Grid.circle(ctx, x: 12, y: 9.2 + head, r: 3.0)
            ctx.strokePath()
            addShoulders(ctx, [6.3, 18.7, 7.6, 16.5, 9.6, 15.3, 12, 15.3, 14.4, 15.3, 16.4, 16.5, 17.7, 18.7], dy: body)
            ctx.strokePath()
        }
        ctx.restoreGState()
    }

    // MARK: Звонки — трубка

    /// Контур трубки: начало и кубические куски (конец, c1, c2).
    /// Трубка симметрична относительно прямой x + y = 24.
    static let handsetStart = CGPoint(x: 7.769, y: 16.231)
    static let handset: [(CGFloat, CGFloat, CGFloat, CGFloat, CGFloat, CGFloat)] = [
        (3.2, 5.2, 4.844, 13.305, 3.2, 9.337),
        (5.2, 3.2, 3.2, 4.095, 4.095, 3.2),
        (7.4, 3.2, 5.9, 3.2, 6.7, 3.2),
        (9.25, 4.45, 8.35, 3.2, 9, 3.65),
        (9.95, 6.7, 9.48, 5.2, 9.72, 5.95),
        (9.3, 8.7, 10.2, 7.5, 9.95, 8.25),
        (8.823, 10.505, 8.85, 9.05, 8.447, 9.799),
        (10.81, 13.19, 9.348, 11.494, 10.018, 12.399),
        (13.495, 15.177, 11.601, 13.982, 12.506, 14.652),
        (15.3, 14.7, 14.201, 15.553, 14.95, 15.15),
        (17.3, 14.05, 15.75, 14.05, 16.5, 13.8),
        (19.55, 14.75, 18.05, 14.28, 18.8, 14.52),
        (20.8, 16.6, 20.35, 15, 20.8, 15.65),
        (20.8, 18.8, 20.8, 17.3, 20.8, 18.1),
        (18.8, 20.8, 20.8, 19.905, 19.905, 20.8),
        (7.769, 16.231, 14.663, 20.8, 10.695, 19.156),
    ]

    static func addHandset(_ ctx: CGContext) {
        ctx.move(to: handsetStart)
        for s in handset {
            ctx.addCurve(to: CGPoint(x: s.0, y: s.1), control1: CGPoint(x: s.2, y: s.3), control2: CGPoint(x: s.4, y: s.5))
        }
        ctx.closePath()
    }

    static func drawCalls(_ ctx: CGContext, filled: Bool, pose: TabGlyphPose) {
        ctx.saveGState()
        ctx.translateBy(x: 12, y: 12)
        ctx.rotate(by: Grid.radians(pose.angle))
        ctx.scaleBy(x: CGFloat(pose.scale), y: CGFloat(pose.scale))
        ctx.translateBy(x: -12, y: -12)
        addHandset(ctx)
        ctx.drawPath(using: filled ? .fillStroke : .stroke)
        ctx.restoreGState()

        // Волны не качаются вместе с трубкой — они «расходятся» от неё.
        let radii: [CGFloat] = [3.8, 7.0]
        for (i, wave) in pose.waves.enumerated() where i < radii.count && wave.alpha > 0 && wave.sweep > 0 {
            ctx.saveGState()
            ctx.setAlpha(CGFloat(wave.alpha))
            let half = 34 * wave.sweep
            ctx.addArc(center: CGPoint(x: 13.4, y: 10.6), radius: radii[i],
                       startAngle: Grid.radians(-45 - half), endAngle: Grid.radians(-45 + half),
                       clockwise: false)
            ctx.strokePath()
            ctx.restoreGState()
        }
    }

    // MARK: Чаты — два пузыря

    struct Bubble {
        var cx: CGFloat, cy: CGFloat, rx: CGFloat, ry: CGFloat
        /// 1 — хвостик слева, −1 — справа.
        var flip: CGFloat
    }

    static let front = Bubble(cx: 9.0, cy: 14.1, rx: 6.7, ry: 5.5, flip: 1)
    static let back = Bubble(cx: 15.0, cy: 8.5, rx: 6.4, ry: 5.2, flip: -1)
    static let frontAnchor = CGPoint(x: 5.4, y: 18.4)
    static let backAnchor = CGPoint(x: 19.4, y: 12.6)
    /// Зазор между передним пузырём и задним.
    static let gap: CGFloat = 1.4

    /// Пузырь: эллипс и хвостик внизу. Хвостик задан в единицах эллипса.
    static func addBubble(_ ctx: CGContext, _ b: Bubble) {
        func m(_ p: CGPoint) -> CGPoint { CGPoint(x: b.cx + b.flip * b.rx * p.x, y: b.cy + b.ry * p.y) }
        let aL = Grid.radians(155)
        let aB = Grid.radians(106 + 360)
        let start = m(CGPoint(x: cos(aL), y: sin(aL)))
        ctx.move(to: start)
        for seg in Grid.unitArc(from: aL, to: aB) {
            ctx.addCurve(to: m(seg.end), control1: m(seg.c1), control2: m(seg.c2))
        }
        ctx.addCurve(to: m(CGPoint(x: -0.98, y: 1.22)),
                     control1: m(CGPoint(x: -0.5, y: 1.09)),
                     control2: m(CGPoint(x: -0.78, y: 1.2)))
        ctx.addCurve(to: start,
                     control1: m(CGPoint(x: -0.95, y: 1.03)),
                     control2: m(CGPoint(x: -0.91, y: 0.68)))
        ctx.closePath()
    }

    static func drawChats(_ ctx: CGContext, filled: Bool, pose: TabGlyphPose) {
        ctx.saveGState()
        Grid.scale(ctx, pose.back, around: backAnchor.x, backAnchor.y)
        addBubble(ctx, back)
        ctx.drawPath(using: filled ? .fillStroke : .stroke)
        ctx.restoreGState()

        ctx.saveGState()
        Grid.scale(ctx, pose.front, around: frontAnchor.x, frontAnchor.y)
        // Вырез под передний пузырь с зазором.
        ctx.saveGState()
        ctx.setBlendMode(.destinationOut)
        ctx.setLineWidth(Grid.stroke + 2 * gap)
        addBubble(ctx, front)
        ctx.drawPath(using: .fillStroke)
        ctx.restoreGState()

        addBubble(ctx, front)
        ctx.drawPath(using: filled ? .fillStroke : .stroke)

        if filled {
            ctx.setBlendMode(.destinationOut)
            for (i, dot) in pose.dots.enumerated() where dot > 0 {
                Grid.circle(ctx, x: front.cx - 3 + 3 * CGFloat(i), y: front.cy, r: 1.2 * CGFloat(dot))
                ctx.fillPath()
            }
        }
        ctx.restoreGState()
    }
}

// MARK: - Кадры

/// Готовые картинки иконок вкладок: контур, заливка и кадры анимации.
/// Рисуются один раз на масштаб экрана и хранятся в памяти.
@MainActor
enum TabIcons {
    /// Сторона картинки в пунктах — как у аватарки в пузырьке «Профиль».
    static let size: CGFloat = 28
    static let framesPerSecond = 60.0

    private struct Key: Hashable {
        var glyph: TabGlyph
        var filled: Bool
        var scale: CGFloat
    }

    private static var rest: [Key: UIImage] = [:]
    private static var animations: [Key: [UIImage]] = [:]

    /// Невыбранная вкладка.
    static func outline(_ glyph: TabGlyph, scale: CGFloat) -> UIImage {
        restImage(Key(glyph: glyph, filled: false, scale: scale))
    }

    /// Выбранная вкладка в покое.
    static func filled(_ glyph: TabGlyph, scale: CGFloat) -> UIImage {
        restImage(Key(glyph: glyph, filled: true, scale: scale))
    }

    /// Кадры анимации выбора; последний — заливка в покое.
    static func frames(_ glyph: TabGlyph, scale: CGFloat) -> [UIImage] {
        let key = Key(glyph: glyph, filled: true, scale: scale)
        if let cached = animations[key] { return cached }
        let count = Int((glyph.duration * framesPerSecond).rounded())
        let frames = (0..<count).map { i in
            render(glyph, filled: true, pose: glyph.pose(at: Double(i) / framesPerSecond), scale: scale)
        } + [filled(glyph, scale: scale)]
        animations[key] = frames
        return frames
    }

    private static func restImage(_ key: Key) -> UIImage {
        if let cached = rest[key] { return cached }
        let image = render(key.glyph, filled: key.filled, pose: nil, scale: key.scale)
        rest[key] = image
        return image
    }

    private static func render(_ glyph: TabGlyph, filled: Bool, pose: TabGlyphPose?, scale: CGFloat) -> UIImage {
        let format = UIGraphicsImageRendererFormat.preferred()
        format.scale = scale
        format.opaque = false
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: size, height: size), format: format)
        let image = renderer.image { context in
            let ctx = context.cgContext
            ctx.scaleBy(x: size / 24, y: size / 24)
            ctx.setFillColor(UIColor.black.cgColor)
            ctx.setStrokeColor(UIColor.black.cgColor)
            glyph.draw(in: ctx, filled: filled, pose: pose)
        }
        // Шаблон: цвет (акцент или серый) подставит таб-бар.
        return image.withRenderingMode(.alwaysTemplate)
    }
}
