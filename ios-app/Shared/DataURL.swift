import Foundation
#if canImport(UIKit)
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
    static func image(_ dataURL: String) -> UIImage? {
        let key = "\(dataURL.count)-\(dataURL.hashValue)" as NSString
        if let cached = cache.object(forKey: key) { return cached }
        guard let data = decode(dataURL), let image = UIImage(data: data) else { return nil }
        cache.setObject(image, forKey: key)
        return image
    }
    #endif
}
