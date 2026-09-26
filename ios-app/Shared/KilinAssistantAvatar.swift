import UIKit

extension KilinAssistant {
    /// Цвета аватара — как у иконки приложения (синий → фиолетовый).
    static let avatarColors: (top: UIColor, bottom: UIColor) = (
        UIColor(red: 0.145, green: 0.388, blue: 0.922, alpha: 1), // #2563eb
        UIColor(red: 0.486, green: 0.227, blue: 0.929, alpha: 1)  // #7c3aed
    )

    /// Аватар Kilin картинкой — для уведомлений (там SwiftUI нет).
    static func avatarPNG(side: CGFloat = 120) -> Data? {
        let size = CGSize(width: side, height: side)
        let renderer = UIGraphicsImageRenderer(size: size)
        let image = renderer.image { context in
            let rect = CGRect(origin: .zero, size: size)
            UIBezierPath(ovalIn: rect).addClip()
            let colors = [avatarColors.top.cgColor, avatarColors.bottom.cgColor] as CFArray
            if let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1]) {
                context.cgContext.drawLinearGradient(gradient, start: .zero, end: CGPoint(x: side, y: side), options: [])
            }
            let configuration = UIImage.SymbolConfiguration(pointSize: side * 0.44, weight: .semibold)
            if let symbol = UIImage(systemName: "sparkles", withConfiguration: configuration)?
                .withTintColor(.white, renderingMode: .alwaysOriginal) {
                let origin = CGPoint(x: (side - symbol.size.width) / 2, y: (side - symbol.size.height) / 2)
                symbol.draw(at: origin)
            }
        }
        return image.pngData()
    }
}
