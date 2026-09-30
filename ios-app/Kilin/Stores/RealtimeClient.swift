import Foundation
import os

extension Notification.Name {
    /// Сервер сообщил, что данные изменились: сторы перечитывают своё.
    static let kilinRealtimeChange = Notification.Name("app.kilin.realtime.change")
    /// Изменился звонок (входящий, ответ, кандидат, конец): опросить /api/calls сейчас.
    static let kilinRealtimeCall = Notification.Name("app.kilin.realtime.call")
}

/// Мгновенные обновления: поток Server-Sent Events `/api/events`.
/// Сервер присылает только сигнал «change» — что именно перечитать, решают
/// сторы. Пока поток жив, опрос редкий (`isConnected`), после обрыва —
/// переподключение с растущей паузой, а опрос снова частый.
@MainActor
@Observable
final class RealtimeClient {
    private(set) var isConnected = false

    private let api: APIClient
    @ObservationIgnored private var task: Task<Void, Never>?
    private static let log = Logger(subsystem: "app.kilin", category: "realtime")

    init(api: APIClient) {
        self.api = api
    }

    func start() {
        guard task == nil else { return }
        task = Task { [weak self] in await self?.run() }
    }

    func stop() {
        task?.cancel()
        task = nil
        isConnected = false
    }

    private func run() async {
        var failures = 0
        while !Task.isCancelled {
            do {
                try await listen()
                failures = 0 // сервер закрыл поток штатно (лимит времени) — сразу заново
            } catch is CancellationError {
                break
            } catch {
                failures += 1
                Self.log.debug("stream dropped: \(error.localizedDescription, privacy: .public)")
            }
            isConnected = false
            let delay = failures == 0 ? 1 : min(30, pow(2, Double(failures)))
            try? await Task.sleep(for: .seconds(delay))
        }
        isConnected = false
    }

    private func listen() async throws {
        guard Keychain.sessionToken != nil else {
            throw APIError(kind: .notConfigured, message: L("Нет входа"))
        }
        var request = api.authorizedRequest(api.url("/api/events"))
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        // Сервер присылает хотя бы пинг раз в 15 секунд.
        request.timeoutInterval = 60

        let (bytes, response) = try await api.session.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else {
            if status == 401 { api.onUnauthorized?() }
            throw APIError(kind: .server, message: L("Поток событий: %@", "\(status)"), status: status)
        }

        // Пустые строки AsyncLineSequence пропускает, поэтому событие
        // считаем пришедшим по строке data: — она у нас всегда после event:.
        var event = "message"
        for try await line in bytes.lines {
            if line.hasPrefix("event:") {
                event = line.dropFirst(6).trimmingCharacters(in: .whitespaces)
            } else if line.hasPrefix("data:") {
                if event == "ready" || event == "change" {
                    if !isConnected { isConnected = true }
                    NotificationCenter.default.post(name: .kilinRealtimeChange, object: nil)
                } else if event == "call" {
                    NotificationCenter.default.post(name: .kilinRealtimeCall, object: nil)
                }
                event = "message"
            }
        }
    }
}
