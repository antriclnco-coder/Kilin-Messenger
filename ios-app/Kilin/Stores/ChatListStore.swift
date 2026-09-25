import SwiftUI
import UserNotifications

/// Список чатов. Сервер не держит постоянных соединений, поэтому пока
/// приложение на экране — опрос раз в 3 секунды; в фоне — только push.
@MainActor
@Observable
final class ChatListStore {
    private(set) var chats: [ChatSummary] = []
    private(set) var loaded = false
    var error: String?

    private let api: APIClient
    @ObservationIgnored private var pollTask: Task<Void, Never>?
    private static let interval: Duration = .seconds(3)

    init(api: APIClient) {
        self.api = api
        if let cached = LocalCache.load([ChatSummary].self, from: "chats") {
            chats = cached
            loaded = true
        }
    }

    var totalUnread: Int {
        chats.filter { !$0.muted }.reduce(0) { $0 + $1.unread }
    }

    func chat(_ id: String) -> ChatSummary? {
        chats.first { $0.id == id }
    }

    func refresh() async {
        do {
            let fresh = try await api.chats()
            if fresh != chats {
                withAnimation(.snappy) { chats = fresh }
                LocalCache.save(fresh, as: "chats")
            }
            loaded = true
            error = nil
            UNUserNotificationCenter.current().setBadgeCount(totalUnread, withCompletionHandler: nil)
        } catch is CancellationError {
        } catch {
            if !loaded { self.error = error.localizedDescription }
        }
    }

    func start() {
        guard pollTask == nil else { return }
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refresh()
                try? await Task.sleep(for: Self.interval)
            }
        }
    }

    func stop() {
        pollTask?.cancel()
        pollTask = nil
    }

    func reset() {
        stop()
        chats = []
        loaded = false
    }

    /// Чат открыли — счётчик гасим сразу, не дожидаясь опроса.
    func markRead(_ chatId: String) {
        guard let index = chats.firstIndex(where: { $0.id == chatId }), chats[index].unread > 0 else { return }
        chats[index].unread = 0
    }

    func setMuted(_ chatId: String, _ muted: Bool) async {
        if let index = chats.firstIndex(where: { $0.id == chatId }) { chats[index].muted = muted }
        do {
            try await api.chatAction(chatId, action: muted ? "mute" : "unmute")
        } catch {
            self.error = error.localizedDescription
            await refresh()
        }
    }
}
