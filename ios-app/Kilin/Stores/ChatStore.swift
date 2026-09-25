import SwiftUI

/// Открытый чат: лента, отправка, «печатает», прочтение.
@MainActor
@Observable
final class ChatStore {
    let chatId: String
    private let api: APIClient
    private let myUsername: String

    private(set) var messages: [Message] = [] {
        didSet { rebuildTimeline() }
    }
    private(set) var pending: [Message] = [] {
        didSet { rebuildTimeline() }
    }
    /// Серверные сообщения + свои неподтверждённые.
    private(set) var timeline: [Message] = []
    /// Лента по дням и сериям. Считается при изменении данных, а не при
    /// каждой перерисовке экрана.
    private(set) var sections: [TimelineDay] = []
    private(set) var typing: [String] = []
    private(set) var loaded = false
    private(set) var total = 0
    var error: String?

    var replyTo: Message?
    var editing: Message?
    var draft: String {
        didSet { LocalCache.setDraft(draft, for: chatId) }
    }

    /// Чат реально на экране и приложение активно — только тогда отмечаем прочитанным.
    var isVisible = false {
        didSet {
            if isVisible, !oldValue { Task { await refresh() } }
        }
    }

    private var limit = 200
    @ObservationIgnored private var pollTask: Task<Void, Never>?
    @ObservationIgnored private var lastTypingSent = Date.distantPast
    @ObservationIgnored private var prepared = false
    /// Номер последнего запроса ленты: ответ более раннего запроса,
    /// пришедший позже, устарел и не должен откатывать ленту назад.
    @ObservationIgnored private var refreshGeneration = 0
    /// Идут правка, удаление или реакция: ответ опроса, начатого до них,
    /// вернул бы старое состояние поверх уже показанного.
    @ObservationIgnored private var mutationsInFlight = 0
    /// Настоящий id с сервера → локальный id своего сообщения.
    @ObservationIgnored private var stableIds: [String: String] = [:]

    /// Лёгкий: SwiftUI может создавать стор при каждой перерисовке родителя.
    /// Кэш с диска читает `prepare()`.
    init(chatId: String, api: APIClient, myUsername: String) {
        self.chatId = chatId
        self.api = api
        self.myUsername = myUsername
        draft = ""
    }

    /// Черновик и кэш ленты — один раз, когда чат открыли.
    func prepare() {
        guard !prepared else { return }
        prepared = true
        let saved = LocalCache.draft(for: chatId)
        if !saved.isEmpty { draft = saved }
        if messages.isEmpty, let cached = LocalCache.load([Message].self, from: "messages-\(chatId)") {
            messages = cached
            loaded = true
        }
    }

    var hasEarlier: Bool { total > messages.count }

    private func rebuildTimeline() {
        let known = Set(messages.map(\.id))
        let merged = messages + pending.filter { !known.contains($0.id) }
        timeline = merged
        sections = ChatTimeline.sections(merged, stableIds: stableIds)
    }

    // MARK: Опрос

    func start() {
        guard pollTask == nil else { return }
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refresh()
                try? await Task.sleep(for: .seconds(2))
            }
        }
    }

    func stop() {
        pollTask?.cancel()
        pollTask = nil
    }

    func refresh() async {
        refreshGeneration += 1
        let generation = refreshGeneration
        do {
            let response = try await api.messages(chatId, markRead: isVisible, limit: limit)
            guard generation == refreshGeneration, mutationsInFlight == 0 else { return }
            let newTotal = response.total ?? response.messages.count
            if newTotal != total { total = newTotal }
            if response.messages != messages {
                messages = response.messages
                LocalCache.save(Array(response.messages.suffix(80)), as: "messages-\(chatId)")
            }
            if response.typing != typing { typing = response.typing }
            let known = Set(messages.map(\.id))
            if pending.contains(where: { $0.delivery == .sent && known.contains($0.id) }) {
                pending.removeAll { $0.delivery == .sent && known.contains($0.id) }
            }
            // Присвоения только при изменении: каждое будит перерисовку экрана.
            if !loaded { loaded = true }
            if error != nil { error = nil }
        } catch is CancellationError {
        } catch let error as APIError where error.kind == .notFound {
            guard generation == refreshGeneration else { return }
            self.error = "Чат не найден"
            loaded = true
            stop()
        } catch {
            guard generation == refreshGeneration else { return }
            if !loaded { self.error = error.localizedDescription }
        }
    }

    func loadEarlier() async {
        limit += 200
        await refresh()
    }

    // MARK: Отправка

    func sendText() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        if let editing {
            self.editing = nil
            draft = ""
            Task { await edit(editing, text: text) }
            return
        }
        guard text.count <= Palette.maxMessageLength else {
            error = "Сообщение длиннее \(Palette.maxMessageLength) символов"
            return
        }
        draft = ""
        let reply = replyTo
        replyTo = nil
        enqueue(text: text, reply: reply, attachment: nil)
    }

    func send(attachment: OutgoingAttachment, caption: String = "") {
        let reply = replyTo
        replyTo = nil
        enqueue(text: caption, reply: reply, attachment: attachment)
    }

    private func enqueue(text: String, reply: Message?, attachment: OutgoingAttachment?) {
        let preview = reply.map {
            ReplyPreview(id: $0.id, sender: $0.sender, text: $0.previewText, attachment: $0.attachment?.kind)
        }
        var message = Message(
            pendingId: "local-" + UUID().uuidString,
            text: text,
            sender: myUsername,
            reply: preview,
            attachmentKind: attachment?.kind,
            localURL: attachment?.localURL
        )
        message.delivery = .sending
        withAnimation(.snappy) { pending.append(message) }
        Task { await deliver(message.id, text: text, replyTo: reply?.id, attachment: attachment) }
    }

    @ObservationIgnored private var outgoingAttachments: [String: OutgoingAttachment] = [:]

    private func deliver(_ localId: String, text: String, replyTo: String?, attachment: OutgoingAttachment?) async {
        if let attachment { outgoingAttachments[localId] = attachment }
        do {
            let serverId = try await api.sendMessage(chatId, text: text, replyTo: replyTo, attachment: attachment)
            outgoingAttachments[localId] = nil
            if let index = pending.firstIndex(where: { $0.id == localId }) {
                if let serverId {
                    if let local = pending[index].localAttachmentURL {
                        MediaStore.shared.adopt(local, messageId: serverId)
                    }
                    stableIds[serverId] = localId
                    pending[index].id = serverId
                }
                pending[index].delivery = .sent
            }
            await refresh()
            // Сервер не вернул id — найти копию в ленте не по чему; после
            // обновления она уже пришла с сервера, локальную убираем, иначе
            // сообщение висело бы дважды.
            if serverId == nil {
                pending.removeAll { $0.id == localId }
            }
        } catch {
            if let index = pending.firstIndex(where: { $0.id == localId }) {
                pending[index].delivery = .failed(error.localizedDescription)
            }
        }
    }

    func retry(_ message: Message) {
        guard let index = pending.firstIndex(where: { $0.id == message.id }) else { return }
        pending[index].delivery = .sending
        let attachment = outgoingAttachments[message.id]
        Task { await deliver(message.id, text: message.text, replyTo: message.reply?.id, attachment: attachment) }
    }

    func discard(_ message: Message) {
        outgoingAttachments[message.id] = nil
        withAnimation { pending.removeAll { $0.id == message.id } }
    }

    // MARK: Действия с сообщениями

    func startEditing(_ message: Message) {
        replyTo = nil
        editing = message
        draft = message.text
    }

    func cancelEditing() {
        editing = nil
        draft = ""
    }

    /// Правка на сервере: пока запрос идёт, ответы опроса не применяются,
    /// после — лента обновляется с сервера.
    private func mutate(_ request: () async throws -> Void) async {
        mutationsInFlight += 1
        do {
            try await request()
        } catch {
            self.error = error.localizedDescription
        }
        mutationsInFlight -= 1
        await refresh()
    }

    private func edit(_ message: Message, text: String) async {
        if let index = messages.firstIndex(where: { $0.id == message.id }) {
            messages[index].text = text
            messages[index].edited = true
        }
        await mutate { try await api.editMessage(chatId, message.id, text: text) }
    }

    func delete(_ message: Message) async {
        withAnimation(.snappy) { messages.removeAll { $0.id == message.id } }
        await mutate { try await api.deleteMessage(chatId, message.id) }
    }

    func toggleReaction(_ emoji: String, on message: Message) async {
        if let index = messages.firstIndex(where: { $0.id == message.id }) {
            var reactions = messages[index].reactions
            if let r = reactions.firstIndex(where: { $0.emoji == emoji }) {
                if reactions[r].mine {
                    reactions[r].count -= 1
                    reactions[r].mine = false
                    if reactions[r].count <= 0 { reactions.remove(at: r) }
                } else {
                    reactions[r].count += 1
                    reactions[r].mine = true
                }
            } else {
                reactions.append(ReactionSummary(emoji: emoji, count: 1, mine: true))
            }
            withAnimation(.bouncy) { messages[index].reactions = reactions }
        }
        await mutate { try await api.toggleReaction(chatId, message.id, emoji: emoji) }
    }

    func forward(_ message: Message, to target: String) async throws {
        try await api.forward(chatId, message.id, to: target)
    }

    // MARK: «Печатает»

    func userTyped() {
        guard editing == nil, Date().timeIntervalSince(lastTypingSent) > 3 else { return }
        lastTypingSent = Date()
        let api = self.api
        let chatId = self.chatId
        Task { await api.sendTyping(chatId) }
    }
}
