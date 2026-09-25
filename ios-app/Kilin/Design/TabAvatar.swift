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
}
