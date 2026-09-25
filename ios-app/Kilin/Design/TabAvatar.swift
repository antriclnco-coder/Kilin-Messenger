import SwiftUI
import UIKit

/// Аватарка для пузырька «Профиль» в таб-баре. Таб-бар берёт из подписи
/// вкладки только картинку, поэтому `AvatarView` рисуется в `UIImage`
/// с режимом `.alwaysOriginal` — иначе система перекрасит её в один цвет.
@MainActor
enum TabAvatar {
    struct Key: Hashable {
        var name: String
        var style: AvatarStyle
        var scale: CGFloat
    }

    static let size: CGFloat = 28

    static let placeholder: UIImage = UIImage(systemName: "person.crop.circle") ?? UIImage()

    static func render(name: String, style: AvatarStyle, scale: CGFloat) -> UIImage? {
        let renderer = ImageRenderer(content: AvatarView(name: name, style: style, size: size))
        renderer.scale = scale
        return renderer.uiImage?.withRenderingMode(.alwaysOriginal)
    }

    /// Кадры «нажатия» аватарки при выборе вкладки; последний — сама аватарка.
    static func popFrames(of image: UIImage, scale: CGFloat) -> [UIImage] {
        let format = UIGraphicsImageRendererFormat.preferred()
        format.scale = scale
        format.opaque = false
        let bounds = CGRect(origin: .zero, size: image.size)
        let renderer = UIGraphicsImageRenderer(size: bounds.size, format: format)
        let count = Int((TabMotion.avatarDuration * TabIcons.framesPerSecond).rounded())
        return (0..<count).map { i in
            let s = CGFloat(TabMotion.avatarScale(at: Double(i) / TabIcons.framesPerSecond))
            let rect = bounds.insetBy(dx: bounds.width * (1 - s) / 2, dy: bounds.height * (1 - s) / 2)
            return renderer.image { _ in image.draw(in: rect) }.withRenderingMode(.alwaysOriginal)
        } + [image]
    }
}
