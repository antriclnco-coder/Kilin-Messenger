import SwiftUI

struct ChatView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase

    @State private var store: ChatStore
    @State private var atBottom = true
    @State private var viewerMessage: Message?
    @State private var forwarding: Message?
    @State private var reporting: Message?
    @State private var deleting: Message?
    @State private var showStrangerNotice = true

    init(chatId: String, app: AppModel) {
        _store = State(initialValue: ChatStore(chatId: chatId, api: app.api, myUsername: app.myUsername))
    }

    private var chat: ChatSummary? { app.chatList.chat(store.chatId) }
    private var isGroup: Bool { chat?.kind == .group }
    private var isBlocked: Bool {
        guard let chat, chat.isPersonal else { return false }
        return app.blocked.contains(chat.name)
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 0) {
                    if store.hasEarlier {
                        Button("Показать ранние сообщения") {
                            Task { await store.loadEarlier() }
                        }
                        .buttonStyle(.glass)
                        .padding(.vertical, 12)
                    }

                    if let chat, chat.stranger, showStrangerNotice {
                        StrangerNotice(chat: chat, blocked: isBlocked) {
                            showStrangerNotice = false
                        }
                        .padding(.vertical, 12)
                    }

                    if store.loaded && store.timeline.isEmpty {
                        emptyState.padding(.top, 80)
                    }

                    ForEach(Self.sections(store.timeline)) { section in
                        DayHeader(date: section.date)
                        ForEach(section.rows) { row in
                            MessageRow(
                                message: row.message,
                                isGroup: isGroup,
                                isFirstInRun: row.first,
                                isLastInRun: row.last,
                                actions: actions
                            )
                            .id(row.message.id)
                        }
                    }

                    Color.clear.frame(height: 1).id(Self.bottomID)
                }
                .padding(.horizontal, 10)
                .padding(.bottom, 8)
            }
            .defaultScrollAnchor(.bottom)
            // Клавиатура, ответ/редактирование, рост поля ввода меняют высоту
            // видимой области — держим низ ленты над панелью ввода.
            .defaultScrollAnchor(.bottom, for: .sizeChanges)
            .scrollDismissesKeyboard(.interactively)
            .scrollEdgeEffectStyle(.soft, for: .bottom)
            .onScrollGeometryChange(for: Bool.self) { geometry in
                geometry.visibleRect.maxY >= geometry.contentSize.height - 120
            } action: { _, isNearBottom in
                atBottom = isNearBottom
            }
            .onChange(of: store.timeline.last?.id) { _, _ in
                guard let last = store.timeline.last else { return }
                if atBottom || last.isOwn {
                    withAnimation(.snappy) { proxy.scrollTo(Self.bottomID, anchor: .bottom) }
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if !atBottom {
                    GlassIconButton(systemImage: "chevron.down", label: "К последним сообщениям") {
                        withAnimation(.snappy) { proxy.scrollTo(Self.bottomID, anchor: .bottom) }
                    }
                    .padding(16)
                    .transition(.scale.combined(with: .opacity))
                }
            }
            .animation(.snappy, value: atBottom)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if isBlocked, let chat {
                    BlockedComposer(username: chat.name)
                } else if store.error == "Чат не найден" {
                    EmptyView()
                } else {
                    ComposerView(store: store, isGroup: isGroup)
                }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbarContent }
        // В чате таб-бар не нужен: он наезжал на панель ввода и ленту.
        .toolbar(.hidden, for: .tabBar)
        .onAppear {
            app.push.activeChatId = store.chatId
            app.chatList.markRead(store.chatId)
            store.isVisible = scenePhase == .active
            store.start()
        }
        .onDisappear {
            store.isVisible = false
            store.stop()
            if app.push.activeChatId == store.chatId { app.push.activeChatId = nil }
            VoicePlayer.shared.stop()
        }
        .onChange(of: scenePhase) { _, phase in
            store.isVisible = phase == .active
            if phase == .active { store.start() } else { store.stop() }
        }
        .fullScreenCover(item: $viewerMessage) { message in
            MediaViewer(message: message)
        }
        .sheet(item: $forwarding) { message in
            ForwardView(message: message, store: store)
                .environment(app)
                .presentationDetents([.medium, .large])
        }
        .sheet(item: $reporting) { message in
            ReportView(chatId: store.chatId, messageId: message.id, username: message.isOwn ? nil : message.sender)
                .environment(app)
                .presentationDetents([.medium])
        }
        .confirmationDialog(
            "Удалить сообщение?",
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible,
            presenting: deleting
        ) { message in
            Button("Удалить у всех", role: .destructive) {
                Task { await store.delete(message) }
            }
        }
        .alert(
            "Не получилось",
            isPresented: Binding(
                get: { store.error != nil && store.error != "Чат не найден" && store.loaded },
                set: { if !$0 { store.error = nil } }
            )
        ) {
            Button("OK", role: .cancel) { store.error = nil }
        } message: {
            Text(store.error ?? "")
        }
    }

    private static let bottomID = "chat-bottom"

    // MARK: Шапка

    @ToolbarContentBuilder
    private var toolbarContent: some ToolbarContent {
        // По центру — стеклянная капсула: имя и статус («в сети», «печатает…»).
        ToolbarItem(placement: .principal) {
            Button(action: openInfo) {
                ChatTitlePill(title: chat?.displayName ?? "Чат", verified: chat?.isSupport == true) {
                    subtitle
                }
            }
            .buttonStyle(.plain)
            .accessibilityHint("Открыть профиль")
        }
        .sharedBackgroundVisibility(.hidden)

        if let chat, chat.isPersonal, !isBlocked {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Позвонить", systemImage: "phone") { app.call(chat) }
            }
        }

        // Справа — аватар: нажатие открывает профиль, долгое — меню чата.
        if let chat {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button(chat.muted ? "Включить звук" : "Без звука", systemImage: chat.muted ? "bell" : "bell.slash") {
                        Task { await app.chatList.setMuted(chat.id, !chat.muted) }
                    }
                    Button(chat.kind == .group ? "О группе" : "Профиль", systemImage: "info.circle") { openInfo() }
                    if chat.isPersonal {
                        Button(isBlocked ? "Разблокировать" : "Заблокировать", systemImage: "hand.raised") {
                            Task { await app.setBlocked(chat.name, !isBlocked) }
                        }
                    }
                } label: {
                    ChatAvatar(chat: chat, size: 38)
                } primaryAction: {
                    openInfo()
                }
                .accessibilityLabel(chat.kind == .group ? "О группе" : "Профиль")
            }
            .sharedBackgroundVisibility(.hidden)
        }
    }

    @ViewBuilder
    private var subtitle: some View {
        if let chat {
            if let typing = Formatters.typing(store.typing, isGroup: chat.kind == .group) {
                TypingLabel(text: typing)
            } else if chat.kind == .group {
                Text(Formatters.members(chat.membersCount))
            } else if chat.isSaved {
                Text("заметки для себя")
            } else if chat.isSupport {
                Text("официальный аккаунт")
            } else if chat.online {
                HStack(spacing: 4) {
                    Circle().fill(.green).frame(width: 6, height: 6)
                    Text("в сети")
                }
                .foregroundStyle(.green)
            } else {
                Text(Formatters.presence(online: false, lastSeenAt: chat.lastSeenAt))
            }
        }
    }

    private func openInfo() {
        guard let chat else { return }
        if chat.kind == .group {
            app.chatPath.append(.groupInfo(chat.id))
        } else if chat.isPersonal || chat.isSupport {
            app.chatPath.append(.profile(chat.name))
        }
    }

    @ViewBuilder
    private var emptyState: some View {
        if let chat, chat.isSaved {
            ContentUnavailableView(
                "Избранное",
                systemImage: "bookmark",
                description: Text("Сохраняйте сюда заметки, ссылки и пересланные сообщения.")
            )
        } else {
            ContentUnavailableView(
                "Сообщений пока нет",
                systemImage: "hand.wave",
                description: Text("Напишите первым — например, «Привет!»")
            )
        }
    }

    // MARK: Действия с сообщениями

    private var actions: MessageActions {
        MessageActions(
            reply: { message in
                store.editing = nil
                store.replyTo = message
            },
            react: { emoji, message in Task { await store.toggleReaction(emoji, on: message) } },
            edit: { store.startEditing($0) },
            delete: { deleting = $0 },
            forward: { forwarding = $0 },
            report: { reporting = $0 },
            open: { viewerMessage = $0 },
            retry: { store.retry($0) },
            discard: { store.discard($0) },
            openProfile: { username in app.chatPath.append(.profile(username)) }
        )
    }

    // MARK: Группировка ленты

    struct Row: Identifiable {
        var message: Message
        var first: Bool
        var last: Bool
        var id: String { message.id }
    }

    struct DaySection: Identifiable {
        var date: Date
        var rows: [Row]
        var id: Date { date }
    }

    /// По дням; подряд идущие сообщения одного автора (в пределах 5 минут) — серия.
    static func sections(_ messages: [Message]) -> [DaySection] {
        let calendar = Calendar.current
        var result: [DaySection] = []
        for (index, message) in messages.enumerated() {
            let previous = index > 0 ? messages[index - 1] : nil
            let next = index + 1 < messages.count ? messages[index + 1] : nil
            func sameRun(_ a: Message?, _ b: Message) -> Bool {
                guard let a else { return false }
                return a.sender == b.sender && a.isOwn == b.isOwn
                    && abs(a.timestamp - b.timestamp) < 5 * 60 * 1000
                    && calendar.isDate(a.date, inSameDayAs: b.date)
            }
            let row = Row(message: message, first: !sameRun(previous, message), last: next.map { !sameRun(message, $0) } ?? true)
            let day = calendar.startOfDay(for: message.date)
            if result.last?.date == day {
                result[result.count - 1].rows.append(row)
            } else {
                result.append(DaySection(date: day, rows: [row]))
            }
        }
        return result
    }
}

struct DayHeader: View {
    var date: Date

    var body: some View {
        Text(Formatters.dayTitle(date))
            .font(.caption.weight(.semibold))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 12)
            .padding(.vertical, 5)
            .background(Color(.secondarySystemBackground), in: .capsule)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Памятка о чате с незнакомцем (App Store 1.2: пожаловаться и заблокировать).
private struct StrangerNotice: View {
    @Environment(AppModel.self) private var app
    var chat: ChatSummary
    var blocked: Bool
    var onClose: () -> Void
    @State private var reporting = false

    var body: some View {
        VStack(spacing: 10) {
            AvatarView(name: chat.displayName, style: chat.style, size: 56)
            Text("\(chat.displayName) нет в ваших контактах")
                .font(.headline)
            if let since = chat.memberSince {
                Text(Formatters.memberSince(since))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Text("Не переходите по подозрительным ссылкам и не сообщайте коды из СМС.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            HStack {
                Button(blocked ? "Разблокировать" : "Заблокировать", role: .destructive) {
                    Task { await app.setBlocked(chat.name, !blocked) }
                }
                Button("Пожаловаться") { reporting = true }
                Button("Всё в порядке", action: onClose)
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
        }
        .padding(16)
        .frame(maxWidth: .infinity)
        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 20))
        .sheet(isPresented: $reporting) {
            ReportView(chatId: chat.id, messageId: nil, username: chat.name)
                .environment(app)
                .presentationDetents([.medium])
        }
    }
}

private struct BlockedComposer: View {
    @Environment(AppModel.self) private var app
    var username: String

    var body: some View {
        HStack {
            Text("Вы заблокировали @\(username)")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Spacer()
            Button("Разблокировать") {
                Task { await app.setBlocked(username, false) }
            }
            .buttonStyle(.glass)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
    }
}

/// Заголовок чата в стеклянной капсуле: имя сверху, статус под ним,
/// оба по центру; длинное имя обрезается, капсула не шире 220 pt.
struct ChatTitlePill<Subtitle: View>: View {
    var title: String
    var verified: Bool
    @ViewBuilder var subtitle: Subtitle

    var body: some View {
        VStack(spacing: 1) {
            HStack(spacing: 4) {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                if verified { VerifiedBadge() }
            }
            subtitle
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, 16)
        .padding(.vertical, 5)
        .frame(minWidth: 120, maxWidth: 220, minHeight: 44)
        .contentShape(.capsule)
        .glassEffect(.regular.interactive(), in: .capsule)
    }
}
