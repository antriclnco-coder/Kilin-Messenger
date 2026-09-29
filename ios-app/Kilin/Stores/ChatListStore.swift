import SwiftUI
import UserNotifications
import WidgetKit

/// Список чатов и папки. Пока приложение на экране, список обновляется по
/// сигналу потока событий (RealtimeClient), а опрос подстраховывает: раз в
/// 30 секунд при живом потоке, раз в 3 — без него. В фоне — только push.
///
/// Производное (`listed`, счётчики, черновики) считается один раз при
/// изменении и присваивается, только если стало другим: экраны читают
/// готовое, а таб-бар не перерисовывается от каждого обновления списка.
@MainActor
@Observable
final class ChatListStore {
    private(set) var chats: [ChatSummary] = [] {
        didSet { rebuildDerived() }
    }
    private(set) var folders: [ChatFolder] = [] {
        didSet { rebuildCounts() }
    }
    private(set) var loaded = false
    var error: String?

    /// Чаты для списка: «Избранное» открывается из профиля, в списке его нет —
    /// на его месте «Системные уведомления».
    private(set) var listed: [ChatSummary] = []
    /// Непрочитанные сообщения без чатов «без звука» — значок на вкладке и иконке.
    private(set) var totalUnread = 0
    /// Чатов с непрочитанным (без выключенного звука) — всего и по папкам.
    private(set) var unreadChats = 0
    private(set) var folderUnread: [String: Int] = [:]
    /// Непустые черновики по id чата.
    private(set) var drafts: [String: String] = [:]
    /// Есть ли каналы — тогда над списком появляется фильтр «Каналы».
    private(set) var hasChannels = false

    private let api: APIClient
    @ObservationIgnored private var pollTask: Task<Void, Never>?
    @ObservationIgnored private var listenTask: Task<Void, Never>?
    @ObservationIgnored private var draftTask: Task<Void, Never>?
    @ObservationIgnored private var coalescedRefresh: Task<Void, Never>?
    @ObservationIgnored private var lastBadge: Int?
    @ObservationIgnored private var lastWidgetChats: [WidgetSnapshot.Chat]?
    @ObservationIgnored private var lastWidgetUnread: Int?

    init(api: APIClient) {
        self.api = api
        if let cached = LocalCache.load([ChatSummary].self, from: "chats") {
            chats = cached
            loaded = true
        }
        folders = LocalCache.load([ChatFolder].self, from: "folders") ?? []
        drafts = LocalCache.drafts()
        // В инициализаторе `didSet` не срабатывает — считаем сами.
        rebuildDerived()
        draftTask = Task { [weak self] in
            for await _ in NotificationCenter.default.notifications(named: .kilinDraftChanged) {
                self?.reloadDrafts()
            }
        }
    }

    func chat(_ id: String) -> ChatSummary? {
        chats.first { $0.id == id }
    }

    /// «Избранное» (сервер заводит его каждому и отдаёт в общем списке).
    var savedChat: ChatSummary? {
        chats.first { $0.isSaved }
    }

    func refresh() async {
        do {
            let response = try await api.chats()
            let fresh = response.chats
            if fresh != chats {
                // Анимация — только когда чаты поменялись местами: иначе
                // каждый опрос анимировал бы весь список ради одной строки.
                if fresh.map(\.id) != chats.map(\.id) {
                    withAnimation(.snappy) { chats = fresh }
                } else {
                    chats = fresh
                }
                LocalCache.save(fresh, as: "chats")
                updateWidget()
            }
            if let freshFolders = response.folders, freshFolders != folders {
                withAnimation(.snappy) { folders = freshFolders }
                LocalCache.save(freshFolders, as: "folders")
            }
            // Присвоения только при изменении: каждое будит перерисовку экранов.
            if !loaded { loaded = true }
            if error != nil { error = nil }
            if lastBadge != totalUnread {
                lastBadge = totalUnread
                UNUserNotificationCenter.current().setBadgeCount(totalUnread, withCompletionHandler: nil)
            }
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
                let live = AppModel.shared.realtime.isConnected
                try? await Task.sleep(for: .seconds(live ? 30 : 3))
            }
        }
        listenTask = Task { [weak self] in
            for await _ in NotificationCenter.default.notifications(named: .kilinRealtimeChange) {
                self?.requestRefresh()
            }
        }
    }

    /// Пачка сигналов с сервера подряд — один запрос списка, а не по запросу на сигнал.
    private func requestRefresh() {
        guard coalescedRefresh == nil else { return }
        coalescedRefresh = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(200))
            guard !Task.isCancelled, let self else { return }
            self.coalescedRefresh = nil
            await self.refresh()
        }
    }

    func stop() {
        coalescedRefresh?.cancel()
        coalescedRefresh = nil
        pollTask?.cancel()
        pollTask = nil
        listenTask?.cancel()
        listenTask = nil
    }

    func reset() {
        stop()
        chats = []
        folders = []
        drafts = [:]
        loaded = false
        lastBadge = nil
        lastWidgetChats = nil
        lastWidgetUnread = nil
        WidgetSnapshot.clear()
        WidgetCenter.shared.reloadAllTimelines()
    }

    // MARK: Закреплённые чаты и папки

    func setPinned(_ chatId: String, _ pinned: Bool) async {
        if let index = chats.firstIndex(where: { $0.id == chatId }) {
            withAnimation(.snappy) { chats[index].pinned = pinned }
        }
        do {
            try await api.chatAction(chatId, action: pinned ? "pin" : "unpin")
        } catch {
            self.error = error.localizedDescription
        }
        await refresh()
    }

    /// Весь список папок уходит на сервер целиком (он общий с веб-версией).
    func saveFolders(_ next: [ChatFolder]) async throws {
        let saved = try await api.saveFolders(next)
        withAnimation(.snappy) { folders = saved }
        LocalCache.save(saved, as: "folders")
    }

    func toggle(_ chatId: String, in folderId: String) async {
        let next = folders.map { folder -> ChatFolder in
            guard folder.id == folderId else { return folder }
            var copy = folder
            if copy.chatIds.contains(chatId) {
                copy.chatIds.removeAll { $0 == chatId }
            } else {
                copy.chatIds.append(chatId)
            }
            return copy
        }
        folders = next
        do {
            try await saveFolders(next)
        } catch {
            self.error = error.localizedDescription
            await refresh()
        }
    }

    func deleteFolder(_ folderId: String) async {
        let next = folders.filter { $0.id != folderId }
        withAnimation(.snappy) { folders = next }
        do {
            try await saveFolders(next)
        } catch {
            self.error = error.localizedDescription
            await refresh()
        }
    }

    // MARK: Производное

    private func rebuildDerived() {
        let nextListed = chats.filter { !$0.isSaved }
        if nextListed != listed { listed = nextListed }
        let nextTotal = chats.reduce(0) { $0 + ($1.muted ? 0 : $1.unread) }
        if nextTotal != totalUnread { totalUnread = nextTotal }
        let nextHasChannels = chats.contains { $0.kind == .channel }
        if nextHasChannels != hasChannels { hasChannels = nextHasChannels }
        rebuildCounts()
    }

    /// Счётчики на капсулах фильтров: раньше каждая капсула перебирала все
    /// чаты на каждой перерисовке.
    private func rebuildCounts() {
        let unreadIds = Set(chats.lazy.filter { $0.unread > 0 && !$0.muted }.map(\.id))
        if unreadIds.count != unreadChats { unreadChats = unreadIds.count }
        var next: [String: Int] = [:]
        for folder in folders {
            next[folder.id] = unreadIds.intersection(folder.chatIds).count
        }
        if next != folderUnread { folderUnread = next }
    }

    private func reloadDrafts() {
        let next = LocalCache.drafts()
        if next != drafts { drafts = next }
    }

    // MARK: Виджет

    private func updateWidget() {
        let top = listed.prefix(6).map { chat in
            WidgetSnapshot.Chat(
                id: chat.id,
                name: chat.displayName,
                emoji: chat.emoji,
                color: chat.color,
                gradient: chat.gradient,
                unread: chat.unread,
                muted: chat.muted,
                pinned: chat.pinned,
                lastText: chat.lastMessage.map { $0.text.isEmpty ? ($0.attachment?.label ?? "") : $0.text } ?? "",
                lastAt: chat.lastMessage?.timestamp
            )
        }
        // Бюджет обновлений виджета ограничен: без изменений в нём — не трогаем.
        let snapshotChats = Array(top)
        guard snapshotChats != lastWidgetChats || totalUnread != lastWidgetUnread else { return }
        lastWidgetChats = snapshotChats
        lastWidgetUnread = totalUnread
        WidgetSnapshot(
            totalUnread: totalUnread,
            chats: snapshotChats,
            updatedAt: Date().timeIntervalSince1970 * 1000
        ).save()
        WidgetCenter.shared.reloadAllTimelines()
    }

    /// Чат открыли — счётчик гасим сразу, не дожидаясь опроса.
    func markRead(_ chatId: String) {
        guard let index = chats.firstIndex(where: { $0.id == chatId }), chats[index].unread > 0 else { return }
        // Одним присвоением: каждое изменение `chats` пересчитывает список.
        var chat = chats[index]
        chat.unread = 0
        chat.mentions = 0
        chats[index] = chat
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
