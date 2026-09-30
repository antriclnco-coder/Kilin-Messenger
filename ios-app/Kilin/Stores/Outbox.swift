import Foundation
import Network
import os

extension Notification.Name {
    /// Сообщение из очереди принято сервером: userInfo — chatId, localId, serverId.
    static let kilinOutboxDelivered = Notification.Name("app.kilin.outbox.delivered")
    /// Сервер отказался принять сообщение: userInfo — chatId, localId, reason.
    static let kilinOutboxFailed = Notification.Name("app.kilin.outbox.failed")
}

/// Сообщение, ждущее отправки. Вложение (data-URL) лежит отдельным файлом,
/// чтобы очередь читалась быстро и не держала мегабайты в памяти.
struct OutboxItem: Codable, Identifiable, Hashable {
    var id: String // локальный id: он же id черновика в ленте
    var clientId: String
    var chatId: String
    var text: String
    var replyTo: String?
    var replyPreview: ReplyPreview?
    var attachmentKind: AttachmentKind?
    var attachmentName: String?
    /// Размер фото/видео в пикселях.
    var mediaWidth: Int?
    var mediaHeight: Int?
    /// Видеосообщение («кружок»).
    var round: Bool?
    /// Имя файла с data-URL в папке очереди.
    var payloadFile: String?
    /// Копия медиа для превью в ленте (фото, голосовое).
    var mediaFile: String?
    var createdAt: Double
    /// Общий id фото/видео одного альбома.
    var albumId: String?
    /// Сервер не принял: причина. Такое сообщение ждёт «Повторить» или «Удалить».
    var failure: String?
}

/// Очередь неотправленных сообщений на диске. Переживает перезапуск,
/// нет сети — ждёт и досылает сама: по появлению связи, по сигналу сервера,
/// при возвращении в приложение. `clientId` не даёт серверу создать дубль,
/// если ответ на отправку потерялся.
@MainActor
@Observable
final class Outbox {
    static let shared = Outbox()

    private(set) var items: [OutboxItem] = []

    @ObservationIgnored private var api: APIClient?
    @ObservationIgnored private var flushing = false
    @ObservationIgnored private var retryTask: Task<Void, Never>?
    @ObservationIgnored private var retryDelay: Double = 5
    @ObservationIgnored private var pathMonitor: NWPathMonitor?
    private static let log = Logger(subsystem: "app.kilin", category: "outbox")

    private static let folder: URL = {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let url = base.appendingPathComponent("Outbox", isDirectory: true)
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }()

    private static var indexURL: URL { folder.appendingPathComponent("queue.json") }

    /// Запись очереди — строго по порядку, иначе старый снимок мог лечь поверх нового.
    private static let diskQueue = DispatchQueue(label: "app.kilin.outbox.disk", qos: .utility)

    private init() {
        if let data = try? Data(contentsOf: Self.indexURL),
           let saved = try? JSONDecoder().decode([OutboxItem].self, from: data) {
            items = saved
        }
        // Файлы уже отправленных сообщений (копии превью) больше не нужны.
        let keep = Set(items.flatMap { [$0.payloadFile, $0.mediaFile].compactMap { $0 } } + ["queue.json"])
        let files = (try? FileManager.default.contentsOfDirectory(atPath: Self.folder.path)) ?? []
        for file in files where !keep.contains(file) {
            try? FileManager.default.removeItem(at: Self.folder.appendingPathComponent(file))
        }
    }

    /// Подключение к API и слежение за сетью — при входе в аккаунт.
    func attach(api: APIClient) {
        self.api = api
        guard pathMonitor == nil else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { path in
            guard path.status == .satisfied else { return }
            Task { @MainActor in await Outbox.shared.flush() }
        }
        monitor.start(queue: DispatchQueue(label: "app.kilin.outbox.path"))
        pathMonitor = monitor
    }

    func items(for chatId: String) -> [OutboxItem] {
        items.filter { $0.chatId == chatId }
    }

    // MARK: Постановка в очередь

    @discardableResult
    func enqueue(chatId: String, text: String, reply: Message?, attachment: OutgoingAttachment?, albumId: String? = nil) -> OutboxItem {
        let id = "local-" + UUID().uuidString
        var item = OutboxItem(
            id: id,
            clientId: UUID().uuidString,
            chatId: chatId,
            text: text,
            replyTo: reply?.id,
            replyPreview: reply.map {
                ReplyPreview(id: $0.id, sender: $0.sender, text: $0.previewText, attachment: $0.attachment?.kind)
            },
            attachmentKind: attachment?.kind,
            attachmentName: attachment?.name,
            mediaWidth: attachment?.width,
            mediaHeight: attachment?.height,
            round: attachment?.round == true ? true : nil,
            createdAt: Date().timeIntervalSince1970 * 1000,
            albumId: albumId
        )
        if let attachment {
            let payload = id + ".dataurl"
            try? Data(attachment.dataURL.utf8).write(to: Self.folder.appendingPathComponent(payload), options: .atomic)
            item.payloadFile = payload
            if let local = attachment.localURL {
                let copy = id + "." + local.pathExtension
                if (try? FileManager.default.copyItem(at: local, to: Self.folder.appendingPathComponent(copy))) != nil {
                    item.mediaFile = copy
                }
            }
        }
        items.append(item)
        persist()
        Task { await flush() }
        return item
    }

    /// Черновик для ленты: своё сообщение с часиками или ошибкой.
    func message(for item: OutboxItem, sender: String) -> Message {
        var message = Message(
            pendingId: item.id,
            text: item.text,
            sender: sender,
            reply: item.replyPreview,
            attachmentKind: item.attachmentKind,
            localURL: item.mediaFile.map { Self.folder.appendingPathComponent($0) },
            mediaWidth: item.mediaWidth,
            mediaHeight: item.mediaHeight,
            round: item.round == true
        )
        message.timestamp = item.createdAt
        message.albumId = item.albumId
        message.delivery = item.failure.map { .failed($0) } ?? .sending
        return message
    }

    func retry(_ id: String) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        items[index].failure = nil
        persist()
        Task { await flush() }
    }

    func discard(_ id: String) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        removeFiles(items[index])
        items.remove(at: index)
        persist()
    }

    /// Выход из аккаунта: чужое неотправленное следующему пользователю не нужно.
    func clear() {
        retryTask?.cancel()
        items.forEach(removeFiles)
        items = []
        persist()
    }

    // MARK: Отправка

    /// Досылает очередь по порядку. Нет сети — останавливается и повторяет
    /// позже с растущей паузой; отказ сервера — помечает сообщение и идёт дальше.
    func flush() async {
        guard !flushing, let api, Keychain.sessionToken != nil else { return }
        flushing = true
        defer { flushing = false }

        while let item = items.first(where: { $0.failure == nil }) {
            let attachment = item.payloadFile.flatMap { file -> OutgoingAttachment? in
                guard let data = try? Data(contentsOf: Self.folder.appendingPathComponent(file)),
                      let kind = item.attachmentKind
                else { return nil }
                return OutgoingAttachment(
                    kind: kind,
                    dataURL: String(decoding: data, as: UTF8.self),
                    name: item.attachmentName ?? L("файл"),
                    localURL: item.mediaFile.map { Self.folder.appendingPathComponent($0) },
                    width: item.mediaWidth,
                    height: item.mediaHeight,
                    round: item.round == true
                )
            }
            if item.payloadFile != nil, attachment == nil {
                mark(item.id, failure: L("Файл вложения потерялся — удалите сообщение"))
                continue
            }
            do {
                let response = try await api.sendMessage(
                    item.chatId,
                    text: item.text,
                    replyTo: item.replyTo,
                    attachment: attachment,
                    clientId: item.clientId,
                    albumId: item.albumId
                )
                delivered(item, serverId: response.id)
                retryDelay = 5
            } catch let error as APIError where Self.isTransient(error) {
                Self.log.debug("outbox waits for network")
                scheduleRetry()
                return
            } catch is CancellationError {
                return
            } catch {
                mark(item.id, failure: error.localizedDescription)
            }
        }
    }

    private static func isTransient(_ error: APIError) -> Bool {
        switch error.kind {
        case .network, .rateLimited, .notConfigured, .unauthorized: true
        case .server: error.status >= 500 || error.status == 0
        default: false
        }
    }

    private func delivered(_ item: OutboxItem, serverId: String?) {
        if let serverId, let media = item.mediaFile {
            // Своё голосовое или фото не скачиваем заново — кладём в кэш под серверным id.
            MediaStore.shared.adopt(Self.folder.appendingPathComponent(media), messageId: serverId)
        }
        items.removeAll { $0.id == item.id }
        if let payload = item.payloadFile {
            try? FileManager.default.removeItem(at: Self.folder.appendingPathComponent(payload))
        }
        persist()
        var info: [String: String] = ["chatId": item.chatId, "localId": item.id]
        if let serverId { info["serverId"] = serverId }
        NotificationCenter.default.post(name: .kilinOutboxDelivered, object: nil, userInfo: info)
    }

    private func mark(_ id: String, failure: String) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        items[index].failure = failure
        persist()
        NotificationCenter.default.post(
            name: .kilinOutboxFailed,
            object: nil,
            userInfo: ["chatId": items[index].chatId, "localId": id, "reason": failure]
        )
    }

    private func scheduleRetry() {
        retryTask?.cancel()
        let delay = retryDelay
        retryDelay = min(retryDelay * 2, 120)
        retryTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            await self?.flush()
        }
    }

    private func removeFiles(_ item: OutboxItem) {
        for file in [item.payloadFile, item.mediaFile].compactMap({ $0 }) {
            try? FileManager.default.removeItem(at: Self.folder.appendingPathComponent(file))
        }
    }

    private func persist() {
        let snapshot = items
        let url = Self.indexURL
        Self.diskQueue.async {
            if let data = try? JSONEncoder().encode(snapshot) {
                try? data.write(to: url, options: .atomic)
            }
        }
    }
}
