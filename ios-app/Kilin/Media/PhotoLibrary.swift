import AVFoundation
import os
import Photos
import UIKit

/// Медиатека для листа вложений: доступ, альбомы, миниатюры для сетки
/// и оригиналы для отправки. Работает через PhotoKit — нужен доступ
/// к фото (полный или «только выбранные»).
@MainActor
@Observable
final class PhotoLibrary {
    enum Access: Equatable {
        case notDetermined, denied, limited, full

        var canRead: Bool { self == .limited || self == .full }
    }

    struct Album: Identifiable, Hashable {
        let id: String
        let title: String
        /// nil — «Недавние»: вся медиатека по дате съёмки.
        let collection: PHAssetCollection?

        static func == (lhs: Album, rhs: Album) -> Bool { lhs.id == rhs.id }
        func hash(into hasher: inout Hasher) { hasher.combine(id) }
    }

    static let recents = Album(id: "recents", title: L("Недавние"), collection: nil)

    private(set) var access: Access = PhotoLibrary.currentAccess()
    private(set) var assets: PHFetchResult<PHAsset> = PHFetchResult()
    private(set) var albums: [Album] = [PhotoLibrary.recents]
    private(set) var album: Album = PhotoLibrary.recents

    @ObservationIgnored private var observer: ChangeObserver?

    nonisolated private static let log = Logger(subsystem: "app.kilin", category: "photos")

    // MARK: Доступ и загрузка

    /// Спросить доступ (если ещё не спрашивали), загрузить фото и следить
    /// за изменениями медиатеки, пока лист открыт.
    func start() async {
        if access == .notDetermined {
            let status = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
            access = Self.access(for: status)
        }
        guard access.canRead else { return }
        if observer == nil {
            let observer = ChangeObserver { [weak self] in
                Task { @MainActor in self?.reload() }
            }
            PHPhotoLibrary.shared().register(observer)
            self.observer = observer
        }
        reload()
    }

    func stop() {
        if let observer { PHPhotoLibrary.shared().unregisterChangeObserver(observer) }
        observer = nil
    }

    /// Вернулись из Настроек — доступ мог поменяться.
    func refreshAccess() async {
        let current = Self.currentAccess()
        guard current != access else { return }
        access = current
        if current.canRead { await start() } else { assets = PHFetchResult() }
    }

    func select(_ album: Album) {
        self.album = album
        assets = Self.fetchAssets(in: album.collection)
    }

    /// Доступ «только выбранные»: системный экран, где их можно поменять.
    /// Изменения придут через наблюдателя медиатеки.
    func manageLimitedSelection() {
        let scene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }
        guard var top = scene?.keyWindow?.rootViewController else { return }
        while let presented = top.presentedViewController { top = presented }
        PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: top)
    }

    private func reload() {
        access = Self.currentAccess()
        guard access.canRead else {
            assets = PHFetchResult()
            return
        }
        albums = Self.fetchAlbums()
        if !albums.contains(album) { album = Self.recents }
        assets = Self.fetchAssets(in: album.collection)
        Self.log.info("Медиатека: доступ \(String(describing: self.access), privacy: .public), в «\(self.album.id, privacy: .public)» \(self.assets.count) шт., альбомов \(self.albums.count)")
    }

    // MARK: Миниатюры

    /// Миниатюра для сетки: сначала быстрая размытая, следом чёткая.
    /// Поток закрывается на чёткой; отмена задачи отменяет запрос.
    func thumbnails(for asset: PHAsset, side: CGFloat) -> AsyncStream<UIImage> {
        let manager = PHImageManager.default()
        return AsyncStream { continuation in
            let options = PHImageRequestOptions()
            options.deliveryMode = .opportunistic
            options.resizeMode = .fast
            options.isNetworkAccessAllowed = true
            let request = manager.requestImage(
                for: asset,
                targetSize: CGSize(width: side, height: side),
                contentMode: .aspectFill,
                options: options
            ) { image, info in
                if image == nil, let error = info?[PHImageErrorKey] as? Error {
                    PhotoLibrary.log.error("Миниатюра не загрузилась: \(error.localizedDescription, privacy: .public)")
                }
                if let image { continuation.yield(image) }
                if (info?[PHImageResultIsDegradedKey] as? Bool) != true { continuation.finish() }
            }
            continuation.onTermination = { _ in manager.cancelImageRequest(request) }
        }
    }

    // MARK: Оригиналы для отправки

    /// Фото для отправки: длинная сторона около 2048 — дальше его
    /// дожмёт MediaEncoder. Фото из iCloud докачивается.
    nonisolated static func image(for asset: PHAsset) async throws -> UIImage {
        try await withCheckedThrowingContinuation { continuation in
            let options = PHImageRequestOptions()
            options.deliveryMode = .highQualityFormat
            options.resizeMode = .fast
            options.isNetworkAccessAllowed = true
            options.version = .current
            PHImageManager.default().requestImage(
                for: asset,
                targetSize: CGSize(width: 2048, height: 2048),
                contentMode: .aspectFit,
                options: options
            ) { image, info in
                // С highQualityFormat ответ один, но черновой кадр — не результат.
                if (info?[PHImageResultIsDegradedKey] as? Bool) == true { return }
                if let image {
                    continuation.resume(returning: image)
                } else {
                    continuation.resume(throwing: MediaEncoder.EncodeError.cannotOpen(L("Не удалось открыть фото")))
                }
            }
        }
    }

    /// Видео для перекодирования в MP4. Из iCloud докачивается.
    nonisolated static func video(for asset: PHAsset) async throws -> AVAsset {
        try await withCheckedThrowingContinuation { continuation in
            let options = PHVideoRequestOptions()
            options.deliveryMode = .mediumQualityFormat
            options.isNetworkAccessAllowed = true
            options.version = .current
            PHImageManager.default().requestAVAsset(forVideo: asset, options: options) { video, _, _ in
                if let video {
                    continuation.resume(returning: video)
                } else {
                    continuation.resume(throwing: MediaEncoder.EncodeError.cannotOpen(L("Не удалось открыть видео")))
                }
            }
        }
    }

    /// Видео для предпросмотра в листе (без перекодирования).
    nonisolated static func playerItem(for asset: PHAsset) async -> AVPlayerItem? {
        await withCheckedContinuation { continuation in
            let options = PHVideoRequestOptions()
            options.deliveryMode = .automatic
            options.isNetworkAccessAllowed = true
            PHImageManager.default().requestPlayerItem(forVideo: asset, options: options) { item, _ in
                continuation.resume(returning: item)
            }
        }
    }

    // MARK: Выборки

    nonisolated private static func currentAccess() -> Access {
        access(for: PHPhotoLibrary.authorizationStatus(for: .readWrite))
    }

    nonisolated private static func access(for status: PHAuthorizationStatus) -> Access {
        switch status {
        case .authorized: .full
        case .limited: .limited
        case .notDetermined: .notDetermined
        default: .denied
        }
    }

    /// Только фото и видео — то, что умеет отправлять сервер.
    private static var mediaPredicate: NSPredicate {
        NSPredicate(
            format: "mediaType IN %@",
            [PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue]
        )
    }

    private static func fetchAssets(in collection: PHAssetCollection?) -> PHFetchResult<PHAsset> {
        let options = PHFetchOptions()
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        options.predicate = mediaPredicate
        if let collection { return PHAsset.fetchAssets(in: collection, options: options) }
        return PHAsset.fetchAssets(with: options)
    }

    /// «Недавние», несколько системных альбомов и альбомы пользователя —
    /// пустые не показываем.
    private static func fetchAlbums() -> [Album] {
        var result = [recents]
        let smart: [(PHAssetCollectionSubtype, String)] = [
            (.smartAlbumFavorites, L("Избранные фото")),
            (.smartAlbumVideos, L("Видео")),
            (.smartAlbumSelfPortraits, L("Селфи")),
            (.smartAlbumScreenshots, L("Снимки экрана")),
        ]
        for (subtype, title) in smart {
            let found = PHAssetCollection.fetchAssetCollections(with: .smartAlbum, subtype: subtype, options: nil)
            if let collection = found.firstObject, hasMedia(collection) {
                result.append(Album(id: collection.localIdentifier, title: title, collection: collection))
            }
        }
        let user = PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumRegular, options: nil)
        for index in 0..<user.count {
            let collection = user.object(at: index)
            guard hasMedia(collection) else { continue }
            result.append(Album(
                id: collection.localIdentifier,
                title: collection.localizedTitle ?? L("Альбом"),
                collection: collection
            ))
        }
        return result
    }

    private static func hasMedia(_ collection: PHAssetCollection) -> Bool {
        let options = PHFetchOptions()
        options.predicate = mediaPredicate
        options.fetchLimit = 1
        return PHAsset.fetchAssets(in: collection, options: options).count > 0
    }
}

/// Photos зовёт наблюдателя на своей очереди — дальше на главный поток
/// переходит сама модель.
private final class ChangeObserver: NSObject, PHPhotoLibraryChangeObserver {
    private let onChange: @Sendable () -> Void

    init(onChange: @escaping @Sendable () -> Void) {
        self.onChange = onChange
    }

    func photoLibraryDidChange(_ changeInstance: PHChange) {
        onChange()
    }
}
