import UIKit
import AVFoundation

/// Вложения сообщений: скачивание с авторизацией и вечный кэш на диске
/// (сервер отдаёт их с `Cache-Control: immutable`).
final class MediaStore: @unchecked Sendable {
    static let shared = MediaStore()

    var api: APIClient?

    private static let folder: URL = {
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        let url = caches.appendingPathComponent("Media", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }()

    private let images = NSCache<NSString, UIImage>()
    private var inflight: [String: Task<URL, Error>] = [:]
    private let lock = NSLock()

    private init() {
        images.countLimit = 200
    }

    static func clearDiskCache() {
        try? FileManager.default.removeItem(at: folder)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    private static func ext(for kind: AttachmentKind, contentType: String?) -> String {
        switch kind {
        case .image:
            if contentType?.contains("png") == true { return "png" }
            if contentType?.contains("gif") == true { return "gif" }
            return "jpg"
        case .video:
            if contentType?.contains("quicktime") == true { return "mov" }
            if contentType?.contains("webm") == true { return "webm" }
            return "mp4"
        case .audio:
            if contentType?.contains("webm") == true { return "webm" }
            if contentType?.contains("ogg") == true { return "ogg" }
            if contentType?.contains("mpeg") == true { return "mp3" }
            return "m4a"
        }
    }

    private func existingFile(messageId: String) -> URL? {
        let prefix = APIClient.segment(messageId) + "."
        let files = (try? FileManager.default.contentsOfDirectory(atPath: Self.folder.path)) ?? []
        return files.first { $0.hasPrefix(prefix) }.map { Self.folder.appendingPathComponent($0) }
    }

    /// Локальный файл вложения (скачивает при первом обращении).
    func file(for message: Message) async throws -> URL {
        if let local = message.localAttachmentURL { return local }
        guard let attachment = message.attachment, !attachment.url.isEmpty else {
            throw APIError(kind: .notFound, message: L("Файл не найден"))
        }
        if let cached = existingFile(messageId: message.id) { return cached }

        if let running = lock.withLock({ inflight[message.id] }) {
            return try await running.value
        }
        let api = self.api
        let messageId = message.id
        let task = Task<URL, Error> {
            guard let api else { throw APIError.network }
            let (data, contentType) = try await api.download(attachment.url)
            let name = APIClient.segment(messageId) + "." + Self.ext(for: attachment.kind, contentType: contentType)
            let url = Self.folder.appendingPathComponent(name)
            try data.write(to: url, options: .atomic)
            return url
        }
        lock.withLock { inflight[messageId] = task }
        defer { lock.withLock { inflight[messageId] = nil } }
        return try await task.value
    }

    /// Своё только что отправленное вложение: кладём файл в кэш под id с сервера,
    /// чтобы не скачивать его обратно.
    func adopt(_ local: URL, messageId: String) {
        let ext = local.pathExtension.isEmpty ? "bin" : local.pathExtension
        let target = Self.folder.appendingPathComponent(APIClient.segment(messageId) + "." + ext)
        guard !FileManager.default.fileExists(atPath: target.path) else { return }
        try? FileManager.default.copyItem(at: local, to: target)
    }

    /// Уже готовая картинка из памяти — без ожидания: строка ленты, снова
    /// появившаяся при прокрутке, сразу рисует фото, а не индикатор загрузки.
    func cachedImage(for message: Message) -> UIImage? {
        let key = (message.attachment?.kind == .video ? "poster-" + message.id : message.id) as NSString
        return images.object(forKey: key)
    }

    /// Запомнить картинку под id сообщения (своё фото после подтверждения
    /// сервером получает настоящий id — скачивать его заново незачем).
    func remember(_ image: UIImage, for message: Message) {
        let key = (message.attachment?.kind == .video ? "poster-" + message.id : message.id) as NSString
        images.setObject(image, forKey: key)
    }

    /// Картинка вложения (уменьшенная до размеров экрана).
    func image(for message: Message) async -> UIImage? {
        let key = message.id as NSString
        if let cached = images.object(forKey: key) { return cached }
        guard let url = try? await file(for: message) else { return nil }
        let image = await Task.detached(priority: .userInitiated) {
            Self.downsample(url: url, maxPixel: 1600)
        }.value
        if let image { images.setObject(image, forKey: key) }
        return image
    }

    /// Кадр-превью видео.
    func videoPoster(for message: Message) async -> UIImage? {
        let key = ("poster-" + message.id) as NSString
        if let cached = images.object(forKey: key) { return cached }
        guard let url = try? await file(for: message) else { return nil }
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 800, height: 800)
        guard let cgImage = try? await generator.image(at: .zero).image else { return nil }
        let image = UIImage(cgImage: cgImage)
        images.setObject(image, forKey: key)
        return image
    }

    static func downsample(url: URL, maxPixel: CGFloat) -> UIImage? {
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithURL(url as CFURL, options) else { return nil }
        let thumbOptions = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixel,
        ] as CFDictionary
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOptions) else { return nil }
        return UIImage(cgImage: cgImage)
    }
}
