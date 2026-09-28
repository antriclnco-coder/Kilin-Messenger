import Foundation
#if canImport(UIKit)
import ImageIO
import UIKit
#endif

/// Работа с data-URL: аватарки приходят в JSON как `data:image/jpeg;base64,...`.
enum DataURL {
    static func make(mime: String, data: Data) -> String {
        "data:\(mime);base64,\(data.base64EncodedString())"
    }

    /// Длина будущего data-URL без его построения: base64 раздувает в 4/3.
    static func length(mime: String, byteCount: Int) -> Int {
        "data:\(mime);base64,".count + ((byteCount + 2) / 3) * 4
    }

    static func decode(_ dataURL: String) -> Data? {
        guard dataURL.hasPrefix("data:"), let comma = dataURL.firstIndex(of: ",") else { return nil }
        let header = dataURL[..<comma]
        let payload = String(dataURL[dataURL.index(after: comma)...])
        if header.hasSuffix(";base64") {
            return Data(base64Encoded: payload, options: .ignoreUnknownCharacters)
        }
        return payload.removingPercentEncoding.map { Data($0.utf8) }
    }

    #if canImport(UIKit)
    private static let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 300
        return cache
    }()

    /// Декодированная картинка из data-URL с кэшем по содержимому.
    /// `maxPixelSize` — нужный размер в пикселях по короткой стороне: фото
    /// уменьшается при декодировании и не держит в памяти полный кадр ради
    /// кружка в 56 pt. `nil` — картинка как есть.
    static func image(_ dataURL: String, maxPixelSize: CGFloat? = nil) -> UIImage? {
        let limit = maxPixelSize.map { Int($0.rounded(.up)) } ?? 0
        let key = cacheKey(dataURL, maxPixelSize: limit)
        if let cached = cache.object(forKey: key) { return cached }
        guard let data = decode(dataURL) else { return nil }
        let image = limit > 0 ? thumbnail(data, minSide: limit) : UIImage(data: data)
        guard let image else { return nil }
        cache.setObject(image, forKey: key)
        return image
    }

    /// Ключ без хэша всей строки: аватарка — десятки КБ base64, а ключ
    /// считается на каждую перерисовку каждой строки списка. Длина и три
    /// выборки (начало, середина, конец) различают картинки не хуже.
    private static func cacheKey(_ dataURL: String, maxPixelSize: Int) -> NSString {
        let utf8 = dataURL.utf8
        let count = utf8.count
        let sample = 256
        var hasher = Hasher()
        hasher.combine(count)
        if count <= sample * 3 {
            hasher.combine(dataURL)
        } else {
            let middle = utf8.index(utf8.startIndex, offsetBy: (count - sample) / 2)
            for byte in utf8.prefix(sample) { hasher.combine(byte) }
            for byte in utf8[middle...].prefix(sample) { hasher.combine(byte) }
            for byte in utf8.suffix(sample) { hasher.combine(byte) }
        }
        return "\(count)-\(hasher.finalize())-\(maxPixelSize)" as NSString
    }

    /// Уменьшенная копия: короткая сторона — не меньше `minSide` пикселей,
    /// чтобы `scaledToFill` в круге не размывал картинку.
    private static func thumbnail(_ data: Data, minSide: Int) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
              let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
              width > 0, height > 0
        else { return UIImage(data: data) }
        let longSide = Double(minSide) * max(width, height) / min(width, height)
        // Картинка и так не больше нужного — уменьшать нечего.
        guard longSide < max(width, height) else { return UIImage(data: data) }
        let options = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: Int(longSide.rounded(.up)),
        ] as CFDictionary
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return UIImage(data: data) }
        return UIImage(cgImage: cgImage)
    }
    #endif
}
