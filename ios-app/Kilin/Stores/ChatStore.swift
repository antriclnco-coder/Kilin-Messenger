import SwiftUI

/// Открытый чат: лента, отправка, «печатает», прочтение.
@MainActor
@Observable
final class ChatStore {
    let chatId: String
    /// Запись кружка: пишет панель ввода, видоискатель посреди ленты рисует `ChatView`.
    let videoNote = VideoNoteRecorder()
    private let api: APIClient
    private let myUsername: String

    private(set) var messages: [Message] = [] {
        didSet { if !batching { rebuildTimeline() } }
    }
    private(set) var pending: [Message] = [] {
        didSet { if !batching { rebuildTimeline() } }
    }
    /// Внутри `batch` лента пересчитывается один раз в конце, а не на каждое присвоение.
    @ObservationIgnored private var batching = false
    /// Серверные сообщения + свои неподтверждённые.
    private(set) var timeline: [Message] = []
    /// Лента по дням и сериям. Считается при изменении данных, а не при
    /// каждой перерисовке экрана.
    private(set) var sections: [TimelineDay] = []
    private(set) var typing: [String] = []
    /// Кто что делает: печатает, записывает голосовое или кружок.
    private(set) var typingActivity: [TypingActivity] = []
    /// Участники группы — для подсказок при упоминании «@» и аватарок в ленте.
    private(set) var members: [ChatMember] = [] {
        didSet { adoptMemberAvatars() }
    }
    /// Фото-аватарки отправителей по логину: сообщения приходят без них (`compact=1`).
    /// Одна и та же строка у всех сообщений одного автора — сравнение лент идёт по указателю.
    @ObservationIgnored private var memberAvatars: [String: String] = [:]
    private(set) var loaded = false
    private(set) var total = 0
    /// Закреплённые (последнее закреплённое — первым) и свои отложенные.
    private(set) var pinned: [PinnedMessage] = []
    private(set) var scheduled: [ScheduledMessage] = []
    /// Голосовые, которые сейчас расшифровываются.
    private(set) var transcribing: Set<String> = []
    var error: String?
    /// Короткое подтверждение («Отправим завтра в 9:00»).
    var notice: String?

    /// Чат с ИИ-ассистентом Kilin: ход его ответа (поток с сервера).
    let assistant: AssistantStream?
    var isAssistant: Bool { assistant != nil }
    /// Канал (`chn:<id>`): ни «печатает», ни упоминаний, посты считают просмотры.
    var isChannel: Bool { chatId.hasPrefix("chn:") }
    /// Сколько символов можно отправить: Kilin — длиннее, людям — как раньше.
    var maxLength: Int {
        isAssistant ? KilinAssistant.maxPromptLength : isChannel ? Palette.maxChannelPostLength : Palette.maxMessageLength
    }

    var replyTo: Message?
    var editing: Message?
    /// Центр кнопки «Отправить» в координатах окна — отсюда «вылетает» своё
    /// сообщение. Пишет панель ввода; экран от этого не перерисовывается.
    @ObservationIgnored var sendOrigin: CGPoint?
    /// Последнее отправленное с панели ввода — его пузырь прилетает от кнопки.
    private(set) var launch: SendLaunch?
    /// Чужие сообщения, пришедшие в открытый чат уже после загрузки ленты, и когда: их пузыри
    /// плавно проявляются (`IncomingArrival`). Раннее, подгруженное сверху, сюда не попадает.
    private(set) var arrivals: [String: Date] = [:]
    /// Черновик пишется на диск не на каждую букву, а через паузу в наборе
    /// (и сразу — при уходе из чата, `stop()`).
    var draft: String {
        didSet {
            guard draft != oldValue else { return }
            scheduleDraftSave()
        }
    }

    /// Чат реально на экране и приложение активно — только тогда отмечаем прочитанным.
    /// Первое обновление делает `start()`, здесь — только возврат при уже идущем опросе.
    var isVisible = false {
        didSet {
            if isVisible, !oldValue, pollTask != nil { requestRefresh() }
        }
    }

    private var limit = 200
    @ObservationIgnored private var pollTask: Task<Void, Never>?
    @ObservationIgnored private var listenTask: Task<Void, Never>?
    @ObservationIgnored private var draftSaveTask: Task<Void, Never>?
    /// Отложенное обновление: пачка сигналов с сервера — один запрос.
    @ObservationIgnored private var coalescedRefresh: Task<Void, Never>?
    @ObservationIgnored private var lastTypingSent = Date.distantPast
    /// Пока идёт запись голосового или кружка — раз в 3 с напоминаем серверу.
    @ObservationIgnored private var activityTask: Task<Void, Never>?
    @ObservationIgnored private var membersLoaded = false
    /// Просмотры постов канала: уже отмеченные и ещё не отправленные (пачкой).
    @ObservationIgnored private var viewedIds: Set<String> = []
    @ObservationIgnored private var unsentViews: [String] = []
    @ObservationIgnored private var viewsTask: Task<Void, Never>?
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
        assistant = KilinAssistant.isChat(chatId) ? AssistantStream(chatId: chatId, api: api) : nil
        draft = ""
        assistant?.onSaved = { [weak self] in
            Task { await self?.refresh() }
        }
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
        // Неотправленное с прошлого раза — снова в ленте, с часиками.
        let queued = Outbox.shared.items(for: chatId).map { Outbox.shared.message(for: $0, sender: myUsername) }
        if !queued.isEmpty { pending = queued }
    }

    var hasEarlier: Bool { total > messages.count }

    private func batch(_ changes: () -> Void) {
        batching = true
        changes()
        batching = false
        rebuildTimeline()
    }

    private func scheduleDraftSave() {
        draftSaveTask?.cancel()
        draftSaveTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            self?.saveDraft()
        }
    }

    private func saveDraft() {
        draftSaveTask?.cancel()
        draftSaveTask = nil
        LocalCache.setDraft(draft, for: chatId)
    }

    /// Обновить ленту чуть позже: сигналы, пришедшие подряд, склеиваются в один запрос.
    func requestRefresh() {
        guard coalescedRefresh == nil else { return }
        coalescedRefresh = Task { [weak self] in
            // Короткая пауза — только склеить пачку сигналов; новое сообщение не должно ждать.
            try? await Task.sleep(for: .milliseconds(40))
            guard !Task.isCancelled, let self else { return }
            self.coalescedRefresh = nil
            await self.refresh()
        }
    }

    private func rebuildTimeline() {
        let known = Set(messages.map(\.id))
        let merged = messages + pending.filter { !known.contains($0.id) }
        timeline = merged
        sections = ChatTimeline.sections(merged, stableIds: stableIds)
    }

    // MARK: Обновление

    /// Пока жив поток событий, лента обновляется по сигналу сервера, а опрос
    /// лишь подстраховывает (раз в 20 с). Без потока — раз в 2 с, как раньше.
    func start() {
        assistant?.start()
        guard pollTask == nil else { return }
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refresh()
                let live = AppModel.shared.realtime.isConnected
                try? await Task.sleep(for: .seconds(live ? 20 : 2))
            }
        }
        listenTask = Task { [weak self] in
            await withTaskGroup(of: Void.self) { group in
                group.addTask { @MainActor [weak self] in
                    for await _ in NotificationCenter.default.notifications(named: .kilinRealtimeChange) {
                        self?.requestRefresh()
                    }
                }
                group.addTask { @MainActor [weak self] in
                    for await note in NotificationCenter.default.notifications(named: .kilinOutboxDelivered) {
                        self?.outboxDelivered(note.userInfo)
                    }
                }
                group.addTask { @MainActor [weak self] in
                    for await note in NotificationCenter.default.notifications(named: .kilinOutboxFailed) {
                        self?.outboxFailed(note.userInfo)
                    }
                }
            }
        }
    }

    /// Пост канала показан на экране: считаем просмотр (один раз за открытие
    /// чата, сервер — один раз на человека). Отправка — пачкой через паузу.
    func viewed(_ messageId: String) {
        guard isChannel, viewedIds.insert(messageId).inserted else { return }
        unsentViews.append(messageId)
        guard viewsTask == nil else { return }
        viewsTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(1.5))
            await self?.flushViews()
        }
    }

    private func flushViews() async {
        viewsTask = nil
        let ids = Array(unsentViews.prefix(100))
        unsentViews.removeFirst(ids.count)
        guard !ids.isEmpty else { return }
        await api.markViewed(chatId, ids: ids)
        if !unsentViews.isEmpty {
            viewsTask = Task { [weak self] in
                try? await Task.sleep(for: .seconds(1.5))
                await self?.flushViews()
            }
        }
    }

    func stop() {
        viewsTask?.cancel()
        if !unsentViews.isEmpty {
            let ids = Array(unsentViews.prefix(100))
            unsentViews.removeAll()
            let chatId = chatId, api = api
            Task { await api.markViewed(chatId, ids: ids) }
        }
        viewsTask = nil
        if draftSaveTask != nil { saveDraft() }
        recordingChanged(nil)
        coalescedRefresh?.cancel()
        coalescedRefresh = nil
        assistant?.stop()
        pollTask?.cancel()
        pollTask = nil
        listenTask?.cancel()
        listenTask = nil
    }

    func refresh() async {
        refreshGeneration += 1
        let generation = refreshGeneration
        do {
            let response = try await api.messages(chatId, markRead: isVisible, limit: limit)
            guard generation == refreshGeneration, mutationsInFlight == 0 else { return }
            let newTotal = response.total ?? response.messages.count
            if newTotal != total { total = newTotal }
            // Новые сообщения и подтверждённые черновики — одним пересчётом ленты.
            let fresh = fillAvatars(response.messages)
            let known = Set(fresh.map(\.id))
            let messagesChanged = fresh != messages
            if loaded, messagesChanged { noteArrivals(in: fresh) }
            let pendingChanged = pending.contains { $0.delivery == .sent && known.contains($0.id) }
            if messagesChanged || pendingChanged {
                batch {
                    if messagesChanged { messages = fresh }
                    if pendingChanged { pending.removeAll { $0.delivery == .sent && known.contains($0.id) } }
                }
            }
            if messagesChanged {
                // На диск — без фото-аватарок: они тяжёлые, а берутся из участников.
                LocalCache.save(fresh.suffix(80).map { message -> Message in
                    var light = message
                    light.senderAvatar = nil
                    return light
                }, as: "messages-\(chatId)")
            }
            assistant?.messagesArrived(known)
            if response.typing != typing { typing = response.typing }
            let activity = response.typingActivity ?? []
            if activity != typingActivity { typingActivity = activity }
            let freshPinned = response.pinned ?? []
            if freshPinned != pinned { pinned = freshPinned }
            let freshScheduled = response.scheduled ?? []
            if freshScheduled != scheduled { scheduled = freshScheduled }
            // Присвоения только при изменении: каждое будит перерисовку экрана.
            if !loaded { loaded = true }
            if error != nil { error = nil }
        } catch is CancellationError {
        } catch let error as APIError where error.kind == .notFound {
            guard generation == refreshGeneration else { return }
            self.error = L("Чат не найден")
            loaded = true
            stop()
        } catch {
            guard generation == refreshGeneration else { return }
            if !loaded { self.error = error.localizedDescription }
        }
    }

    /// Подставляет фото-аватарки отправителей из списка участников.
    private func fillAvatars(_ list: [Message]) -> [Message] {
        guard !memberAvatars.isEmpty else { return list }
        return list.map { message in
            guard message.senderAvatar == nil, let avatar = memberAvatars[message.sender] else { return message }
            var filled = message
            filled.senderAvatar = avatar
            return filled
        }
    }

    /// Список участников пришёл (или изменился): лента получает их аватарки.
    private func adoptMemberAvatars() {
        var map: [String: String] = [:]
        for member in members {
            if let username = member.username, let avatar = member.avatar { map[username] = avatar }
        }
        memberAvatars = map
        guard !map.isEmpty else { return }
        let filled = fillAvatars(messages)
        if filled != messages { messages = filled }
    }

    /// Новее всего, что уже в ленте, и не от меня — появится с анимацией.
    private func noteArrivals(in fresh: [Message]) {
        let newest = messages.last?.timestamp ?? 0
        let known = Set(messages.map(\.id))
        let arrived = fresh.filter { !$0.isOwn && $0.timestamp > newest && !known.contains($0.id) }
        guard !arrived.isEmpty else { return }
        let now = Date.now
        var next = arrivals.filter { now.timeIntervalSince($0.value) < 10 }
        for message in arrived { next[message.id] = now }
        arrivals = next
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
        guard text.count <= maxLength else {
            error = L("Сообщение длиннее %@ символов", "\(maxLength)")
            return
        }
        draft = ""
        let reply = replyTo
        replyTo = nil
        enqueue(text: text, reply: reply, attachment: nil)
    }

    /// albumId — общий у фото/видео, отправленных вместе: лента покажет их одной сеткой.
    func send(attachment: OutgoingAttachment, caption: String = "", albumId: String? = nil) {
        let reply = replyTo
        replyTo = nil
        enqueue(text: caption, reply: reply, attachment: attachment, albumId: albumId)
    }

    /// Сообщение уходит в очередь на диске (Outbox): она досылает его сама,
    /// даже если сети сейчас нет или приложение закроют.
    private func enqueue(text: String, reply: Message?, attachment: OutgoingAttachment?, albumId: String? = nil) {
        let item = Outbox.shared.enqueue(chatId: chatId, text: text, reply: reply, attachment: attachment, albumId: albumId)
        let message = Outbox.shared.message(for: item, sender: myUsername)
        // Альбом в ленте — одна строка с id первого фото: летит она.
        let sameAlbum = albumId != nil && launch?.albumId == albumId && launch?.isFresh == true
        if let origin = sendOrigin, !sameAlbum {
            launch = SendLaunch(rowId: message.id, albumId: albumId, origin: origin, date: .now)
        }
        // Без анимации вставки: ленту к низу ведёт экран, а две анимации
        // (вставка строки и прокрутка) вместе давали рывок. Полёт пузыря —
        // только отрисовка (`SendFlight`), раскладку он не трогает.
        pending.append(message)
    }

    private func outboxDelivered(_ info: [AnyHashable: Any]?) {
        guard let info, info["chatId"] as? String == chatId, let localId = info["localId"] as? String,
              let index = pending.firstIndex(where: { $0.id == localId })
        else { return }
        if let serverId = info["serverId"] as? String {
            stableIds[serverId] = localId
            let isVoice = pending[index].attachment?.kind == .audio
            batch {
                pending[index].id = serverId
                pending[index].delivery = .sent
            }
            Task {
                await refresh()
                // Kilin понимает голосовые по расшифровке: делаем её сразу,
                // сервер ждёт её перед ответом.
                if isVoice, isAssistant, let voice = messages.first(where: { $0.id == serverId }) {
                    await transcribe(voice, reportErrors: false)
                }
            }
        } else {
            // Сервер не вернул id — найти копию в ленте не по чему: обновляем
            // ленту и убираем черновик, иначе сообщение висело бы дважды.
            Task {
                await refresh()
                pending.removeAll { $0.id == localId }
            }
        }
    }

    private func outboxFailed(_ info: [AnyHashable: Any]?) {
        guard let info, info["chatId"] as? String == chatId, let localId = info["localId"] as? String,
              let index = pending.firstIndex(where: { $0.id == localId })
        else { return }
        pending[index].delivery = .failed(info["reason"] as? String ?? L("Сервер не принял сообщение"))
    }

    func retry(_ message: Message) {
        guard let index = pending.firstIndex(where: { $0.id == message.id }) else { return }
        pending[index].delivery = .sending
        Outbox.shared.retry(message.id)
    }

    func discard(_ message: Message) {
        Outbox.shared.discard(message.id)
        withAnimation { pending.removeAll { $0.id == message.id } }
    }

    // MARK: Отложенные

    /// Текст из поля (или вложение с подписью) — отправить в выбранное время.
    func schedule(at date: Date, attachment: OutgoingAttachment? = nil) async {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || attachment != nil else { return }
        guard text.count <= maxLength else {
            error = L("Сообщение длиннее %@ символов", "\(maxLength)")
            return
        }
        let reply = replyTo
        draft = ""
        replyTo = nil
        do {
            let response = try await api.sendMessage(
                chatId, text: text, replyTo: reply?.id, attachment: attachment,
                clientId: UUID().uuidString, sendAt: date
            )
            let when = response.sendAt.map { Date(timeIntervalSince1970: $0 / 1000) } ?? date
            notice = L("Отправим %@", "\(Formatters.scheduleStamp(when))")
        } catch {
            // Не ушло — возвращаем текст в поле, а не теряем молча.
            if draft.isEmpty { draft = text }
            replyTo = replyTo ?? reply
            self.error = error.localizedDescription
        }
        await refresh()
    }

    func sendScheduledNow(_ item: ScheduledMessage) async {
        withAnimation { scheduled.removeAll { $0.id == item.id } }
        await mutate { try await api.sendScheduledNow(chatId, item.id) }
    }

    func cancelScheduled(_ item: ScheduledMessage) async {
        withAnimation { scheduled.removeAll { $0.id == item.id } }
        await mutate { try await api.cancelScheduled(chatId, item.id) }
    }

    // MARK: Закреплённые

    func isPinned(_ message: Message) -> Bool {
        pinned.contains { $0.id == message.id }
    }

    func setPinned(_ message: Message, _ value: Bool) async {
        if value {
            let preview = PinnedMessage(
                id: message.id, text: message.previewText, sender: message.sender,
                attachment: message.attachment?.kind, timestamp: message.timestamp
            )
            withAnimation(.snappy) { pinned.insert(preview, at: 0) }
        } else {
            withAnimation(.snappy) { pinned.removeAll { $0.id == message.id } }
        }
        await mutate { try await api.setPinned(chatId, message.id, pinned: value) }
    }

    /// Открепить по id: сообщения может не быть в загруженной части ленты.
    func unpin(_ messageId: String) async {
        withAnimation(.snappy) { pinned.removeAll { $0.id == messageId } }
        await mutate { try await api.setPinned(chatId, messageId, pinned: false) }
    }

    // MARK: Поиск и переход к сообщению

    func search(_ query: String) async throws -> [SearchHit] {
        try await api.search(chatId, query: query)
    }

    /// Догружает ленту так, чтобы в ней оказалось сообщение, после которого
    /// ещё `fromEnd` сообщений. Возвращает, получилось ли.
    func ensureLoaded(fromEnd: Int) async -> Bool {
        if fromEnd < messages.count { return true }
        limit = max(limit, fromEnd + 50)
        await refresh()
        return fromEnd < messages.count
    }

    /// То же по id: догружает ранние сообщения, пока не найдёт (закрепы, цитаты).
    func ensureLoaded(messageId: String) async -> Bool {
        var attempts = 0
        while !messages.contains(where: { $0.id == messageId }), hasEarlier, attempts < 10 {
            attempts += 1
            await loadEarlier()
        }
        return messages.contains { $0.id == messageId }
    }

    /// Id строки ленты для сообщения: у своих подтверждённых он локальный.
    func rowId(for messageId: String) -> String? {
        for day in sections {
            // Фото из середины альбома живёт в строке его первого фото.
            if let row = day.rows.first(where: { $0.message.id == messageId || $0.album.contains { $0.id == messageId } }) {
                return row.id
            }
        }
        return nil
    }

    // MARK: Расшифровка голосовых

    /// Распознаёт голосовое на iPhone и сохраняет текст на сервере —
    /// его увидят все участники, и в веб-версии тоже.
    func transcribe(_ message: Message, reportErrors: Bool = true) async {
        guard message.attachment?.kind == .audio, !transcribing.contains(message.id) else { return }
        transcribing.insert(message.id)
        defer { transcribing.remove(message.id) }
        do {
            let file = try await MediaStore.shared.file(for: message)
            let text = try await Transcriber.transcribe(url: file)
            if let index = messages.firstIndex(where: { $0.id == message.id }) {
                withAnimation(.snappy) { messages[index].transcript = text }
            }
            await mutate { try await api.saveTranscript(chatId, message.id, text: text) }
        } catch {
            if reportErrors { self.error = error.localizedDescription }
        }
    }

    // MARK: Kilin

    /// Остановить ответ: уже написанное останется в чате.
    func stopAssistant() async {
        do {
            try await api.stopAssistant(chatId)
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// Ответить заново: последний ответ Kilin заменится новым.
    func regenerateAssistant() async {
        assistant?.dismissFailure()
        if let last = messages.last, !last.isOwn, KilinAssistant.isKilin(last.sender) {
            let lastId = last.id
            withAnimation(.snappy) { messages.removeAll { $0.id == lastId } }
        }
        await mutate { try await api.regenerateAssistant(chatId) }
    }

    /// Очистить переписку: Kilin забудет разговор. Идущий ответ останавливается,
    /// неотправленное — выбрасывается, кэш ленты — тоже, чтобы при следующем
    /// открытии старая переписка не мелькнула.
    func clearAssistant() async {
        if assistant?.isBusy == true { try? await api.stopAssistant(chatId) }
        for item in pending { Outbox.shared.discard(item.id) }
        replyTo = nil
        if editing != nil { cancelEditing() }
        assistant?.reset()
        withAnimation(.snappy) {
            batch {
                messages = []
                pending = []
            }
            pinned = []
            total = 0
        }
        LocalCache.save([Message](), as: "messages-\(chatId)")
        await mutate { try await api.clearAssistant(chatId) }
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

    /// Фото из альбома сервер удаляет вместе со всем альбомом — и лента тоже.
    func delete(_ message: Message) async {
        withAnimation(.snappy) {
            messages.removeAll { $0.id == message.id || (message.albumId != nil && $0.isOwn && $0.albumId == message.albumId) }
        }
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
            // Без отскока: пузырь и высота ленты перелетали итоговый размер
            // и откатывались — сообщение «уезжало» и возвращалось.
            withAnimation(.snappy(duration: 0.25)) { messages[index].reactions = reactions }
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

    /// Началась запись голосового (`.voice`) или кружка (`.video`) — собеседники
    /// видят «записывает…»; nil — запись кончилась (отправили или отменили).
    func recordingChanged(_ kind: TypingActivity.Kind?) {
        let wasActive = activityTask != nil
        activityTask?.cancel()
        activityTask = nil
        let api = self.api
        let chatId = self.chatId
        guard let kind, kind != .text, !isAssistant else {
            if wasActive { Task { await api.sendActivity(chatId, kind: "stop") } }
            return
        }
        activityTask = Task {
            while !Task.isCancelled {
                await api.sendActivity(chatId, kind: kind.rawValue)
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    // MARK: Группа: упоминания и «кто прочитал»

    /// Участники группы для подсказок «@» — один раз за открытие чата.
    func loadMembersIfNeeded() async {
        guard !membersLoaded else { return }
        membersLoaded = true
        do {
            members = try await api.chatInfo(chatId).members
        } catch {
            membersLoaded = false
        }
    }

    /// Подсказки для «@…» в конце черновика: участники, чей логин или имя
    /// начинается с набранного. nil — сейчас упоминание не набирается.
    func mentionSuggestions() -> [ChatMember]? {
        guard let query = Self.mentionQuery(in: draft) else { return nil }
        let matches = members.filter { member in
            guard let username = member.username, username != myUsername else { return false }
            if query.isEmpty { return true }
            if username.hasPrefix(query) { return true }
            return (member.fullName ?? "").lowercased().split(separator: " ").contains { $0.hasPrefix(query) }
        }
        return Array(matches.prefix(6))
    }

    /// «@логин » вместо набранного «@лог».
    func insertMention(_ username: String) {
        guard let query = Self.mentionQuery(in: draft) else { return }
        draft = String(draft.dropLast(query.count + 1)) + "@\(username) "
    }

    /// Набираемое упоминание: последнее слово черновика начинается с «@».
    static func mentionQuery(in text: String) -> String? {
        guard let at = text.lastIndex(of: "@") else { return nil }
        let tail = text[text.index(after: at)...]
        // «@» — начало слова, а не часть почты (a@b).
        if at > text.startIndex, !text[text.index(before: at)].isWhitespace { return nil }
        guard tail.count <= 20, tail.allSatisfy({ $0.isLetter || $0.isNumber || $0 == "_" }) else { return nil }
        return tail.lowercased()
    }

    func readers(of message: Message) async throws -> ReadersResponse {
        try await api.readers(chatId, message.id)
    }

    // MARK: Боты

    /// Описание и команды бота — в чате с ботом; nil, пока не загружены.
    private(set) var botInfo: BotInfo?
    @ObservationIgnored private var botInfoLoaded = false

    func loadBotInfoIfNeeded() async {
        guard !botInfoLoaded else { return }
        botInfoLoaded = true
        do {
            botInfo = try await api.chatInfo(chatId).bot
        } catch {
            botInfoLoaded = false
        }
    }

    /// Нажатие кнопки под сообщением бота: ответ бота (подсказка) или nil.
    func pressButton(_ button: MessageButton, on message: Message) async -> ButtonAnswer? {
        guard let data = button.data else { return nil }
        do {
            return try await api.pressButton(chatId, message.id, data: data)
        } catch {
            self.error = error.localizedDescription
            return nil
        }
    }

    /// Подсказки команд при вводе «/» в чате с ботом: команды, начинающиеся
    /// с набранного. nil — команда сейчас не набирается.
    func commandSuggestions() -> [BotCommand]? {
        guard let commands = botInfo?.commands, !commands.isEmpty, draft.hasPrefix("/"), !draft.contains(" ") else { return nil }
        let query = draft.dropFirst().lowercased()
        let matches = commands.filter { query.isEmpty || $0.command.hasPrefix(query) }
        return matches.isEmpty ? nil : Array(matches.prefix(20))
    }

    /// Команда из подсказки уходит сразу, набранное «/ком» стирается.
    func pickCommand(_ command: BotCommand) {
        draft = ""
        sendCommand(command.command)
    }

    /// Нажали «/команду» в сообщении бота или в подсказках: отправляем её сразу, как в Telegram.
    /// В личной переписке с ботом «@имя» не нужно — оно только в группах.
    func sendCommand(_ command: String) {
        let name = command.split(separator: "@", maxSplits: 1).first.map(String.init) ?? command
        guard !name.isEmpty, editing == nil else { return }
        enqueue(text: "/\(name)", reply: nil, attachment: nil)
    }
}
