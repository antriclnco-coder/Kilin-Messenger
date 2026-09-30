import Foundation
import os

/// Ход ответа Kilin в открытом чате: поток Server-Sent Events
/// `GET /api/chats/<id>/assistant`. Сервер присылает снимок состояния
/// (`state`), продолжение текста (`delta`), конец (`done` — ответ сохранён
/// в чат) или ошибку. Готовый ответ приходит в ленту обычным сообщением —
/// до этого живой пузырь показывает текст из потока.
@MainActor
@Observable
final class AssistantStream {
    enum Phase: Equatable {
        case idle
        /// Сообщение получено, ответ вот-вот начнётся.
        case waiting
        /// Модель размышляет — текста ещё нет.
        case thinking
        case writing
        case failed(String)
    }

    private(set) var phase: Phase = .idle
    /// Что Kilin делает, пока текста нет: «Ищу: …», «Читаю сайт…» (поиск в интернете).
    private(set) var activity: String?
    /// Текст ответа, пока он печатается и пока готовое сообщение не пришло в ленту.
    private(set) var text = ""
    /// Ответ сохранён на сервере под этим id — ждём его в ленте.
    private(set) var savedMessageId: String?

    var isBusy: Bool { phase == .waiting || phase == .thinking || phase == .writing }

    var failure: String? {
        if case .failed(let message) = phase { return message }
        return nil
    }

    /// Ответ сохранён — стор перечитывает ленту.
    @ObservationIgnored var onSaved: (() -> Void)?

    private let chatId: String
    private let api: APIClient
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var generationId: String?
    /// Куски текста копятся и попадают в `text` не чаще ~16 раз в секунду:
    /// каждое присвоение перерисовывает пузырь с разбором Markdown.
    @ObservationIgnored private var buffer = ""
    @ObservationIgnored private var flushTask: Task<Void, Never>?
    private static let log = Logger(subsystem: "app.kilin", category: "assistant")

    init(chatId: String, api: APIClient) {
        self.chatId = chatId
        self.api = api
    }

    func start() {
        guard task == nil else { return }
        task = Task { [weak self] in await self?.run() }
    }

    func stop() {
        task?.cancel()
        task = nil
        flush()
    }

    /// Готовые сообщения ленты: пришёл сохранённый ответ — живой пузырь не нужен.
    func messagesArrived(_ ids: Set<String>) {
        guard let saved = savedMessageId, ids.contains(saved) else { return }
        savedMessageId = nil
        if !isBusy { text = "" }
    }

    /// Переписку очистили: живой пузырь и ошибка больше не нужны.
    func reset() {
        dropBuffer()
        generationId = nil
        savedMessageId = nil
        text = ""
        activity = nil
        phase = .idle
    }

    /// Ошибку закрыли или начали заново — прячем её до следующего события.
    func dismissFailure() {
        if case .failed = phase { phase = .idle }
    }

    // MARK: Поток

    private func run() async {
        var failures = 0
        while !Task.isCancelled {
            do {
                try await listen()
                failures = 0 // сервер закрыл поток по лимиту времени — сразу заново
            } catch is CancellationError {
                break
            } catch let error as URLError where error.code == .cancelled {
                break
            } catch {
                failures += 1
                Self.log.debug("assistant stream dropped: \(error.localizedDescription, privacy: .public)")
            }
            let delay = failures == 0 ? 0.5 : min(20, pow(2, Double(failures)))
            try? await Task.sleep(for: .seconds(delay))
        }
    }

    private func listen() async throws {
        var request = api.authorizedRequest(api.url(api.assistantPath(chatId)))
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        // Сервер шлёт пинг раз в 15 секунд.
        request.timeoutInterval = 60

        let (bytes, response) = try await api.session.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            if status == 401 { api.onUnauthorized?() }
            throw APIError(kind: .server, message: L("Поток Kilin: %@", "\(status)"), status: status)
        }

        // Пустые строки AsyncLineSequence пропускает — событие применяем
        // по строке data:, она у сервера всегда после event:.
        var event = "message"
        for try await line in bytes.lines {
            if line.hasPrefix("event:") {
                event = line.dropFirst(6).trimmingCharacters(in: .whitespaces)
            } else if line.hasPrefix("data:") {
                let json = Data(line.dropFirst(5).trimmingCharacters(in: .whitespaces).utf8)
                let payload = (try? JSONDecoder().decode(Payload.self, from: json)) ?? Payload()
                apply(event, payload)
                event = "message"
            }
        }
    }

    private struct Payload: Decodable {
        var id: String?
        var phase: String?
        var text: String?
        var messageId: String?
        var message: String?
        var activity: String?
    }

    private func apply(_ event: String, _ payload: Payload) {
        switch event {
        case "state":
            dropBuffer()
            generationId = payload.id
            let phase: Phase = switch payload.phase ?? "" {
            case "thinking": .thinking
            case "writing": .writing
            default: .waiting
            }
            // Новый ответ: прошлый (если ещё не дошёл до ленты) уже не показываем.
            if savedMessageId != nil, payload.text?.isEmpty != false { savedMessageId = nil }
            if text != (payload.text ?? "") { text = payload.text ?? "" }
            if self.phase != phase { self.phase = phase }
            if activity != payload.activity { activity = payload.activity }
        case "delta":
            guard let chunk = payload.text, payload.id == generationId else { return }
            if phase != .writing { phase = .writing }
            if activity != nil { activity = nil }
            buffer += chunk
            scheduleFlush()
        case "done":
            flush()
            generationId = nil
            activity = nil
            if let messageId = payload.messageId, !text.isEmpty {
                savedMessageId = messageId
            } else {
                text = ""
            }
            phase = .idle
            onSaved?()
        case "error":
            flush()
            generationId = nil
            activity = nil
            if savedMessageId == nil { text = "" }
            phase = .failed(payload.message.map { Localization.server($0) } ?? L("Kilin не смог ответить"))
        case "idle":
            dropBuffer()
            generationId = nil
            activity = nil
            if savedMessageId == nil { text = "" }
            if phase != .idle { phase = .idle }
        default:
            break
        }
    }

    /// Текст выходит из буфера порциями каждые ~50 мс, а не кусками по мере прихода из сети:
    /// ответ «печатается» ровно, а не скачками. Порция растёт вместе с очередью — отставание
    /// от сервера не копится (буфер пустеет за ~0,2 с), а `done` выводит остаток сразу.
    private func scheduleFlush() {
        guard flushTask == nil else { return }
        flushTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(50))
                guard !Task.isCancelled, let self else { return }
                self.dripStep()
                if self.buffer.isEmpty {
                    self.flushTask = nil
                    return
                }
            }
        }
    }

    private func dripStep() {
        guard !buffer.isEmpty else { return }
        let count = min(buffer.count, max(4, buffer.count / 5))
        text += buffer.prefix(count)
        buffer.removeFirst(count)
    }

    private func flush() {
        flushTask?.cancel()
        flushTask = nil
        guard !buffer.isEmpty else { return }
        text += buffer
        buffer = ""
    }

    private func dropBuffer() {
        flushTask?.cancel()
        flushTask = nil
        buffer = ""
    }
}
