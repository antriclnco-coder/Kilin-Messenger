import UIKit
import AVFoundation
import CoreTransferable
import UniformTypeIdentifiers

/// Подготовка вложений под лимиты сервера (data-URL внутри JSON).
enum MediaEncoder {
    enum EncodeError: LocalizedError {
        case tooLarge(String)
        case cannotOpen(String)
        case unreadable

        var errorDescription: String? {
            switch self {
            case .tooLarge(let message), .cannotOpen(let message): message
            case .unreadable: L("Не удалось прочитать файл")
            }
        }
    }

    private static var tempFolder: URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("Outgoing", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    // MARK: Фото

    /// JPEG с длинной стороной ≤ 2048, качество подбирается под лимит.
    static func image(_ image: UIImage) async throws -> OutgoingAttachment {
        try await Task.detached(priority: .userInitiated) {
            let resized = MediaEncoder.resize(image, maxSide: 2048)
            var quality: CGFloat = 0.85
            var side: CGFloat = 2048
            var current = resized
            while true {
                if let data = current.jpegData(compressionQuality: quality),
                   DataURL.length(mime: "image/jpeg", byteCount: data.count) <= Palette.maxImageDataURL {
                    let url = MediaEncoder.tempFolder.appendingPathComponent(UUID().uuidString + ".jpg")
                    try data.write(to: url)
                    return OutgoingAttachment(
                        kind: .image,
                        dataURL: DataURL.make(mime: "image/jpeg", data: data),
                        name: "photo.jpg",
                        localURL: url,
                        width: Int((current.size.width * current.scale).rounded()),
                        height: Int((current.size.height * current.scale).rounded())
                    )
                }
                if quality > 0.45 {
                    quality -= 0.1
                } else if side > 900 {
                    side *= 0.75
                    current = MediaEncoder.resize(image, maxSide: side)
                    quality = 0.7
                } else {
                    throw MediaEncoder.EncodeError.tooLarge(L("Фото слишком большое"))
                }
            }
        }.value
    }

    /// Квадратная аватарка 512×512, data-URL ≤ 300 000 символов.
    static func avatar(_ image: UIImage) async -> String? {
        await Task.detached(priority: .userInitiated) {
            let square = MediaEncoder.cropSquare(image)
            var side: CGFloat = 512
            while side >= 128 {
                let scaled = MediaEncoder.resize(square, maxSide: side)
                var quality: CGFloat = 0.85
                while quality >= 0.4 {
                    if let data = scaled.jpegData(compressionQuality: quality),
                       DataURL.length(mime: "image/jpeg", byteCount: data.count) <= Palette.maxAvatarDataURL {
                        return DataURL.make(mime: "image/jpeg", data: data)
                    }
                    quality -= 0.1
                }
                side *= 0.75
            }
            return nil
        }.value
    }

    static func resize(_ image: UIImage, maxSide: CGFloat) -> UIImage {
        let size = image.size
        let longest = max(size.width, size.height)
        guard longest > maxSide else { return image.normalizedOrientation() }
        let scale = maxSide / longest
        let target = CGSize(width: (size.width * scale).rounded(), height: (size.height * scale).rounded())
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        return UIGraphicsImageRenderer(size: target, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: target))
        }
    }

    static func cropSquare(_ image: UIImage) -> UIImage {
        let normalized = image.normalizedOrientation()
        let side = min(normalized.size.width, normalized.size.height)
        let origin = CGPoint(x: (normalized.size.width - side) / 2, y: (normalized.size.height - side) / 2)
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { _ in
            normalized.draw(at: CGPoint(x: -origin.x, y: -origin.y))
        }
    }

    // MARK: Видео

    /// Перекодирование в MP4 (H.264/AAC) с понижением качества до лимита.
    static func video(at source: URL) async throws -> OutgoingAttachment {
        try await video(AVURLAsset(url: source))
    }

    /// То же для видео из медиатеки (PHImageManager отдаёт AVAsset).
    static func video(_ asset: AVAsset) async throws -> OutgoingAttachment {
        let size = await displaySize(of: asset)
        for preset in [AVAssetExportPresetMediumQuality, AVAssetExportPresetLowQuality] {
            guard let session = AVAssetExportSession(asset: asset, presetName: preset) else { continue }
            let output = tempFolder.appendingPathComponent(UUID().uuidString + ".mp4")
            session.shouldOptimizeForNetworkUse = true
            try await session.export(to: output, as: .mp4)
            let size = (try? FileManager.default.attributesOfItem(atPath: output.path)[.size] as? Int) ?? Int.max
            if DataURL.length(mime: "video/mp4", byteCount: size) <= Palette.maxVideoDataURL {
                let data = try Data(contentsOf: output)
                return OutgoingAttachment(
                    kind: .video,
                    dataURL: DataURL.make(mime: "video/mp4", data: data),
                    name: "video.mp4",
                    localURL: output,
                    width: size.map { Int($0.width) },
                    height: size.map { Int($0.height) }
                )
            }
            try? FileManager.default.removeItem(at: output)
        }
        throw EncodeError.tooLarge(L("Видео больше 4 МБ — выберите покороче"))
    }

    /// Видеосообщение («кружок»): середина кадра квадратом 480×480 с учётом
    /// поворота и зеркала фронтальной камеры, MP4 под лимит сервера.
    static func videoNote(at source: URL) async throws -> OutgoingAttachment {
        let asset = AVURLAsset(url: source)
        defer { try? FileManager.default.removeItem(at: source) }
        guard let track = try await asset.loadTracks(withMediaType: .video).first else {
            throw EncodeError.cannotOpen(L("Не удалось открыть видео"))
        }
        let (natural, transform) = try await track.load(.naturalSize, .preferredTransform)
        let duration = try await asset.load(.duration)

        // Кадр после поворота лежит в `oriented`; сдвигаем его в начало
        // координат, режем середину квадратом и уменьшаем до `side`.
        let side: CGFloat = 480
        let oriented = CGRect(origin: .zero, size: natural).applying(transform)
        let square = min(abs(oriented.width), abs(oriented.height))
        guard square > 0 else { throw EncodeError.cannotOpen(L("Не удалось открыть видео")) }
        let scale = side / square
        let placement = transform
            .concatenating(CGAffineTransform(translationX: -oriented.minX, y: -oriented.minY))
            .concatenating(CGAffineTransform(
                translationX: -(abs(oriented.width) - square) / 2,
                y: -(abs(oriented.height) - square) / 2
            ))
            .concatenating(CGAffineTransform(scaleX: scale, y: scale))

        let layer = AVMutableVideoCompositionLayerInstruction(assetTrack: track)
        layer.setTransform(placement, at: .zero)
        let instruction = AVMutableVideoCompositionInstruction()
        instruction.timeRange = CMTimeRange(start: .zero, duration: duration)
        instruction.layerInstructions = [layer]
        let composition = AVMutableVideoComposition()
        composition.renderSize = CGSize(width: side, height: side)
        composition.frameDuration = CMTime(value: 1, timescale: 30)
        composition.instructions = [instruction]

        for preset in [AVAssetExportPresetMediumQuality, AVAssetExportPresetLowQuality] {
            guard let session = AVAssetExportSession(asset: asset, presetName: preset) else { continue }
            let output = tempFolder.appendingPathComponent(UUID().uuidString + ".mp4")
            session.videoComposition = composition
            session.shouldOptimizeForNetworkUse = true
            try await session.export(to: output, as: .mp4)
            let size = (try? FileManager.default.attributesOfItem(atPath: output.path)[.size] as? Int) ?? Int.max
            if DataURL.length(mime: "video/mp4", byteCount: size) <= Palette.maxVideoDataURL {
                let data = try Data(contentsOf: output)
                return OutgoingAttachment(
                    kind: .video,
                    dataURL: DataURL.make(mime: "video/mp4", data: data),
                    name: "round.mp4",
                    localURL: output,
                    width: Int(side),
                    height: Int(side),
                    round: true
                )
            }
            try? FileManager.default.removeItem(at: output)
        }
        throw EncodeError.tooLarge(L("Видеосообщение слишком большое — запишите покороче"))
    }

    /// Размер кадра с учётом поворота (вертикальное видео — вертикальное).
    private static func displaySize(of asset: AVAsset) async -> CGSize? {
        guard let track = try? await asset.loadTracks(withMediaType: .video).first,
              let loaded = try? await track.load(.naturalSize, .preferredTransform)
        else { return nil }
        let size = loaded.0.applying(loaded.1)
        let width = abs(size.width).rounded(), height = abs(size.height).rounded()
        guard width > 0, height > 0 else { return nil }
        return CGSize(width: width, height: height)
    }

    // MARK: Голосовое

    static func voice(at url: URL) throws -> OutgoingAttachment {
        let data = try Data(contentsOf: url)
        guard DataURL.length(mime: "audio/mp4", byteCount: data.count) <= Palette.maxAudioDataURL else {
            throw EncodeError.tooLarge(L("Голосовое слишком длинное"))
        }
        return OutgoingAttachment(
            kind: .audio,
            dataURL: DataURL.make(mime: "audio/mp4", data: data),
            name: "voice.m4a",
            localURL: url
        )
    }
}

extension UIImage {
    /// Картинка без EXIF-поворота: иначе после перекодирования она «ляжет на бок».
    func normalizedOrientation() -> UIImage {
        guard imageOrientation != .up else { return self }
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = scale
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in
            draw(in: CGRect(origin: .zero, size: size))
        }
    }
}

/// Видео из PhotosPicker — копия файла во временной папке.
struct PickedMovie: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { movie in
            SentTransferredFile(movie.url)
        } importing: { received in
            let target = FileManager.default.temporaryDirectory
                .appendingPathComponent(UUID().uuidString)
                .appendingPathExtension(received.file.pathExtension.isEmpty ? "mov" : received.file.pathExtension)
            try FileManager.default.copyItem(at: received.file, to: target)
            return PickedMovie(url: target)
        }
    }
}
