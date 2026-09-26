import SwiftUI

/// Быстрые фильтры над списком и свои папки (общие с веб-версией).
enum ChatFilter: Hashable {
    case all, unread, personal, groups
    case folder(String)
}

struct ChatListView: View {
    @Environment(AppModel.self) private var app
    @State private var showNewChat = false
    @State private var filter = ""
    @State private var chatFilter: ChatFilter = .all
    @State private var editingFolders = false
    /// Режим «Изменить»: выбор нескольких чатов, как в Telegram.
    @State private var isSelecting = false
    @State private var selection: Set<String> = []

    private var activeFolder: ChatFolder? {
        guard case .folder(let id) = chatFilter else { return nil }
        return app.chatList.folders.first { $0.id == id }
    }

    private var chats: [ChatSummary] {
        let all = app.chatList.chats
        let query = filter.trimmingCharacters(in: .whitespaces).lowercased()
        // Во время поиска фильтр не действует: ищем по всем чатам.
        guard query.isEmpty else {
            return all.filter {
                $0.displayName.lowercased().contains(query) || ($0.lastMessage?.text.lowercased().contains(query) ?? false)
            }
        }
        switch chatFilter {
        case .all: return all
        case .unread: return all.filter { $0.unread > 0 }
        case .personal: return all.filter { $0.kind == .dm }
        case .groups: return all.filter { $0.kind == .group }
        case .folder:
            guard let folder = activeFolder else { return all }
            return all.filter { folder.chatIds.contains($0.id) }
        }
    }

    var body: some View {
        content
            // Заголовок нужен для кнопки «назад» и VoiceOver; на экране
            // его место занимает `ChatListStatus`.
            .navigationTitle("Чаты")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $filter, placement: .navigationBarDrawer(displayMode: .always), prompt: "Поиск")
            .toolbar { toolbarItems }
            .toolbar(isSelecting ? .hidden : .automatic, for: .tabBar)
            .safeAreaInset(edge: .bottom) {
                if isSelecting {
                    ChatSelectionBar(
                        selected: selectedChats,
                        hasUnread: (selection.isEmpty ? app.chatList.chats : selectedChats).contains { $0.unread > 0 },
                        onRead: readSelected,
                        onMute: muteSelected,
                        onPin: pinSelected
                    )
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .animation(.snappy, value: isSelecting)
            .refreshable { await app.chatList.refresh() }
            .sheet(isPresented: $showNewChat) {
                NewChatView()
                    .environment(app)
            }
            .sheet(isPresented: $editingFolders) {
                FolderEditorView()
                    .environment(app)
            }
            .onChange(of: app.chatList.folders) { _, folders in
                // Папку удалили (здесь или в вебе) — возвращаемся ко всем чатам.
                if case .folder(let id) = chatFilter, !folders.contains(where: { $0.id == id }) {
                    chatFilter = .all
                }
            }
            .onChange(of: app.chatList.chats) { _, chats in
                // Выбранный чат исчез (удалили, вышли из группы) — убираем из выбора.
                let ids = Set(chats.map(\.id))
                if !selection.isSubset(of: ids) { selection.formIntersection(ids) }
            }
    }

    // MARK: Панель

    @ToolbarContentBuilder
    private var toolbarItems: some ToolbarContent {
        if isSelecting || !app.chatList.chats.isEmpty {
            ToolbarItem(placement: .topBarLeading) {
                Button(isSelecting ? "Готово" : "Изменить") { setSelecting(!isSelecting) }
                    .fontWeight(isSelecting ? .semibold : .regular)
            }
        }
        ToolbarItem(placement: .principal) {
            ChatListStatus(
                selectedCount: isSelecting ? selection.count : nil,
                offline: app.chatList.loaded && app.chatList.error != nil
            )
        }
        if !isSelecting {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Новый чат", systemImage: "square.and.pencil") { showNewChat = true }
            }
        }
    }

    // MARK: Выбор чатов

    private var selectedChats: [ChatSummary] {
        app.chatList.chats.filter { selection.contains($0.id) }
    }

    private func setSelecting(_ value: Bool) {
        withAnimation(.snappy) {
            isSelecting = value
            selection = []
        }
    }

    private func toggleSelection(_ chatId: String) {
        if selection.contains(chatId) {
            selection.remove(chatId)
        } else {
            selection.insert(chatId)
        }
    }

    /// Ничего не выбрано — читаем все чаты.
    private func readSelected() {
        let targets = (selection.isEmpty ? app.chatList.chats : selectedChats).filter { $0.unread > 0 }
        for chat in targets { app.chatList.markRead(chat.id) }
        setSelecting(false)
        Task {
            for chat in targets {
                _ = try? await app.api.messages(chat.id, markRead: true, limit: 1)
            }
        }
    }

    private func muteSelected() {
        let chats = selectedChats
        let mute = !chats.allSatisfy(\.muted)
        setSelecting(false)
        Task {
            for chat in chats where chat.muted != mute {
                await app.chatList.setMuted(chat.id, mute)
            }
        }
    }

    private func pinSelected() {
        let chats = selectedChats
        let pin = !chats.allSatisfy(\.pinned)
        setSelecting(false)
        Task {
            for chat in chats where chat.pinned != pin {
                await app.chatList.setPinned(chat.id, pin)
            }
        }
    }

    // MARK: Список

    private var filterBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                FilterChip(title: "Все", selected: chatFilter == .all) { chatFilter = .all }
                FilterChip(
                    title: "Непрочитанные",
                    count: app.chatList.chats.filter { $0.unread > 0 && !$0.muted }.count,
                    selected: chatFilter == .unread
                ) { chatFilter = .unread }
                FilterChip(title: "Личные", selected: chatFilter == .personal) { chatFilter = .personal }
                FilterChip(title: "Группы", selected: chatFilter == .groups) { chatFilter = .groups }
                ForEach(app.chatList.folders) { folder in
                    FilterChip(
                        title: [folder.emoji, folder.name].compactMap { $0 }.joined(separator: " "),
                        count: app.chatList.chats.filter { folder.chatIds.contains($0.id) && $0.unread > 0 && !$0.muted }.count,
                        selected: chatFilter == .folder(folder.id)
                    ) { chatFilter = .folder(folder.id) }
                }
                Button("Папки", systemImage: "folder.badge.gearshape") { editingFolders = true }
                    .labelStyle(.iconOnly)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .frame(width: 34, height: 32)
                    .accessibilityLabel("Настроить папки")
            }
            .padding(.horizontal, ChatRow.inset)
            .padding(.vertical, 4)
        }
        .animation(.snappy, value: chatFilter)
    }

    @ViewBuilder
    private var content: some View {
        if !app.chatList.loaded {
            if let error = app.chatList.error {
                ContentUnavailableView {
                    Label("Нет связи", systemImage: "wifi.exclamationmark")
                } description: {
                    Text(error)
                } actions: {
                    Button("Повторить") { Task { await app.chatList.refresh() } }
                        .buttonStyle(.glass)
                }
            } else {
                ProgressView("Загрузка…")
            }
        } else if chats.isEmpty && filter.isEmpty && chatFilter != .all {
            List {
                filterBar
                    .listRowInsets(EdgeInsets())
                    .listRowSeparator(.hidden)
                ContentUnavailableView(
                    chatFilter == .unread ? "Всё прочитано" : "Здесь пока пусто",
                    systemImage: chatFilter == .unread ? "checkmark.message" : "folder",
                    description: Text(activeFolder != nil
                        ? "Добавьте чаты в папку: долгое нажатие на чат → «В папку»."
                        : "Подходящих чатов пока нет.")
                )
                .listRowSeparator(.hidden)
            }
            .listStyle(.plain)
        } else if chats.isEmpty {
            if filter.isEmpty {
                ContentUnavailableView {
                    Label("Пока пусто", systemImage: "bubble.left.and.bubble.right")
                } description: {
                    Text("Найдите друзей по имени и начните переписку.")
                } actions: {
                    Button("Новый чат") { showNewChat = true }
                        .buttonStyle(.glassProminent)
                }
            } else {
                ContentUnavailableView.search(text: filter)
            }
        } else {
            List {
                if filter.isEmpty {
                    filterBar
                        .listRowInsets(EdgeInsets())
                        .listRowSeparator(.hidden)
                }
                ForEach(chats) { chat in
                    row(for: chat)
                    .listRowInsets(EdgeInsets(top: 0, leading: ChatRow.inset, bottom: 0, trailing: ChatRow.inset))
                    .listRowSeparator(.hidden)
                    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                        Button {
                            Task { await app.chatList.setMuted(chat.id, !chat.muted) }
                        } label: {
                            Label(chat.muted ? "Со звуком" : "Без звука", systemImage: chat.muted ? "bell" : "bell.slash")
                        }
                        .tint(.indigo)
                    }
                    .swipeActions(edge: .leading) {
                        Button {
                            Task { await app.chatList.setPinned(chat.id, !chat.pinned) }
                        } label: {
                            Label(chat.pinned ? "Открепить" : "Закрепить", systemImage: chat.pinned ? "pin.slash" : "pin")
                        }
                        .tint(.orange)
                        if chat.unread > 0 {
                            Button {
                                app.chatList.markRead(chat.id)
                                Task { _ = try? await app.api.messages(chat.id, markRead: true, limit: 1) }
                            } label: {
                                Label("Прочитано", systemImage: "checkmark.message")
                            }
                            .tint(.blue)
                        }
                    }
                    .contextMenu {
                        Button(chat.pinned ? "Открепить" : "Закрепить вверху", systemImage: chat.pinned ? "pin.slash" : "pin") {
                            Task { await app.chatList.setPinned(chat.id, !chat.pinned) }
                        }
                        Menu("В папку", systemImage: "folder") {
                            ForEach(app.chatList.folders) { folder in
                                Toggle(isOn: Binding(
                                    get: { folder.chatIds.contains(chat.id) },
                                    set: { _ in Task { await app.chatList.toggle(chat.id, in: folder.id) } }
                                )) {
                                    Text([folder.emoji, folder.name].compactMap { $0 }.joined(separator: " "))
                                }
                            }
                            Button(app.chatList.folders.isEmpty ? "Создать папку…" : "Настроить папки…", systemImage: "folder.badge.plus") {
                                editingFolders = true
                            }
                        }
                        Button(chat.muted ? "Включить звук" : "Без звука", systemImage: chat.muted ? "bell" : "bell.slash") {
                            Task { await app.chatList.setMuted(chat.id, !chat.muted) }
                        }
                        if chat.isPersonal {
                            Button("Позвонить", systemImage: "phone") { app.call(chat) }
                            Button("Профиль", systemImage: "person.crop.circle") {
                                app.chatPath.append(.profile(chat.name))
                            }
                        }
                    }
                }
            }
            .listStyle(.plain)
            .contentMargins(.top, 4, for: .scrollContent)
        }
    }

    /// Обычно строка открывает чат; в режиме «Изменить» — отмечает его.
    @ViewBuilder
    private func row(for chat: ChatSummary) -> some View {
        let divider = chat.id != chats.last?.id
        if isSelecting {
            let selected = selection.contains(chat.id)
            Button { toggleSelection(chat.id) } label: {
                HStack(spacing: 12) {
                    SelectionMark(selected: selected)
                    ChatRow(chat: chat, showsDivider: divider)
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(selected ? .isSelected : [])
            .transition(.move(edge: .leading).combined(with: .opacity))
        } else {
            // Ссылка прозрачная — без системной стрелки справа.
            ChatRow(chat: chat, showsDivider: divider)
                .background {
                    NavigationLink(value: ChatRoute.chat(chat.id)) { EmptyView() }
                        .opacity(0)
                }
        }
    }
}

/// Строка чата. Сетка: аватар 56 pt, отступ 14 pt, справа две строки —
/// имя и время по одной базовой линии, превью (до двух строк) и счётчик.
/// Вместо системных линий — тонкий разделитель от начала текста,
/// который растворяется к правому краю.
struct ChatRow: View {
    var chat: ChatSummary
    var showsDivider = true

    static let inset: CGFloat = 16
    static let avatarSize: CGFloat = 56
    static let spacing: CGFloat = 14

    @Environment(\.displayScale) private var displayScale

    private var hasUnread: Bool { chat.unread > 0 }

    var body: some View {
        HStack(alignment: .center, spacing: Self.spacing) {
            ChatAvatar(chat: chat, size: Self.avatarSize)

            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    HStack(spacing: 4) {
                        Text(chat.displayName)
                            .font(.body.weight(.semibold))
                            .lineLimit(1)
                        if chat.isAssistant { VerifiedBadge() }
                        if chat.stranger { StrangerTag() }
                        if chat.muted {
                            Image(systemName: "bell.slash.fill")
                                .font(.caption2)
                                .foregroundStyle(.tertiary)
                                .accessibilityLabel("Без звука")
                        }
                        if chat.pinned {
                            Image(systemName: "pin.fill")
                                .font(.caption2)
                                .foregroundStyle(.tertiary)
                                .rotationEffect(.degrees(45))
                                .accessibilityLabel("Закреплён")
                        }
                    }
                    .layoutPriority(1)

                    Spacer(minLength: 8)

                    if let last = chat.lastMessage {
                        HStack(spacing: 3) {
                            if last.isOwn {
                                ReadTicks(read: last.read)
                                    .foregroundStyle(last.read ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
                            }
                            Text(Formatters.listStamp(Date(timeIntervalSince1970: last.timestamp / 1000)))
                                .font(.footnote.monospacedDigit())
                                .foregroundStyle(hasUnread && !chat.muted ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
                        }
                        .fixedSize()
                    }
                }

                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    preview
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .topLeading)
                    if hasUnread {
                        UnreadBadge(count: chat.unread, muted: chat.muted)
                    }
                }
            }
        }
        .padding(.vertical, 10)
        .frame(minHeight: Self.avatarSize + 20)
        .overlay(alignment: .bottom) {
            if showsDivider {
                LinearGradient(
                    colors: [Color.primary.opacity(0.12), Color.primary.opacity(0)],
                    startPoint: .leading,
                    endPoint: .trailing
                )
                .frame(height: 1 / displayScale)
                .padding(.leading, Self.avatarSize + Self.spacing)
                .padding(.trailing, -Self.inset)
                .accessibilityHidden(true)
            }
        }
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var preview: some View {
        if let typing = Formatters.typing(chat.typing, isGroup: chat.kind == .group) {
            TypingLabel(text: typing)
        } else if let last = chat.lastMessage {
            // Один Text, чтобы перенос на вторую строку шёл сплошным потоком.
            let author = last.isOwn && chat.kind != .saved
                ? Text("Вы: ").foregroundStyle(.primary.opacity(0.75))
                : Text("")
            let icon = last.attachment.map { Text("\(Image(systemName: $0.symbol)) ") } ?? Text("")
            // Ответы Kilin — в Markdown: в превью без звёздочек и решёток.
            let summary = last.text.isEmpty
                ? (last.attachment?.label ?? "")
                : (chat.isAssistant ? MarkdownText.plain(String(last.text.prefix(600))) : last.text)
            Text("\(author)\(icon)\(summary)")
        } else if chat.isSaved {
            Text("Заметки и пересланное — только для вас")
        } else if chat.stranger {
            Text("Новый собеседник")
        } else {
            Text("Нет сообщений")
        }
    }
}

/// Метка «незнакомый» у имени: написал человек, с которым вы раньше
/// не общались (как в веб-версии).
struct StrangerTag: View {
    var body: some View {
        Text("незнакомый")
            .font(.caption2.weight(.medium))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .background(Color.primary.opacity(0.07), in: .capsule)
            .fixedSize()
    }
}

/// Счётчик непрочитанных: круг для одной цифры, капсула для больших чисел.
struct UnreadBadge: View {
    var count: Int
    var muted: Bool
    @ScaledMetric(relativeTo: .caption) private var height: CGFloat = 22

    var body: some View {
        Text(count > 99 ? "99+" : "\(count)")
            .font(.caption.weight(.bold).monospacedDigit())
            .foregroundStyle(muted ? Color.primary : Color.white)
            .padding(.horizontal, 6)
            .frame(minWidth: height, minHeight: height)
            .background(muted ? AnyShapeStyle(Color(.tertiarySystemFill)) : AnyShapeStyle(.tint), in: .capsule)
            .fixedSize()
            .accessibilityLabel("\(count) непрочитанных")
    }
}

/// «печатает…» с анимированными точками.
struct TypingLabel: View {
    var text: String

    var body: some View {
        HStack(spacing: 5) {
            TypingDots()
            Text(text)
        }
        .foregroundStyle(.tint)
    }
}

struct TypingDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 0.25, paused: reduceMotion)) { context in
            let step = Int(context.date.timeIntervalSinceReferenceDate * 4) % 3
            HStack(spacing: 2) {
                ForEach(0..<3, id: \.self) { index in
                    Circle()
                        .frame(width: 4, height: 4)
                        .opacity(reduceMotion || index == step ? 1 : 0.35)
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// Одна галочка — доставлено, две — прочитано.
/// Галочки статуса — те же контуры, что в веб-версии (viewBox 18×12):
/// одна — доставлено, вторая дорисовывается — прочитано.
struct ReadTicks: View {
    var read: Bool
    @ScaledMetric(relativeTo: .caption2) private var height: CGFloat = 11

    var body: some View {
        TicksShape(read: read)
            .stroke(style: StrokeStyle(lineWidth: 1.6 * height / 12, lineCap: .round, lineJoin: .round))
            .frame(width: height * 18 / 12, height: height)
            .animation(.easeOut(duration: 0.26), value: read)
            .accessibilityElement()
            .accessibilityLabel(read ? "Прочитано" : "Доставлено")
    }
}

private struct TicksShape: Shape {
    var read: Bool

    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 18, sy = rect.height / 12
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x * sx, y: rect.minY + y * sy)
        }
        var path = Path()
        path.move(to: p(1.5, 6.5))
        path.addLine(to: p(4.6, 9.6))
        path.addLine(to: p(10.4, 2.6))
        if read {
            path.move(to: p(8.3, 9.1))
            path.addLine(to: p(8.8, 9.6))
            path.addLine(to: p(14.6, 2.6))
        }
        return path
    }
}

/// Капсула фильтра над списком чатов: выбранная — залита акцентом.
struct FilterChip: View {
    var title: String
    var count = 0
    var selected: Bool
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Text(title).lineLimit(1)
                if count > 0 {
                    Text("\(count)")
                        .font(.caption2.weight(.bold).monospacedDigit())
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .background(selected ? AnyShapeStyle(Color.white.opacity(0.25)) : AnyShapeStyle(.tint), in: .capsule)
                        .foregroundStyle(.white)
                }
            }
            .font(.subheadline.weight(.medium))
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .foregroundStyle(selected ? AnyShapeStyle(Color.white) : AnyShapeStyle(.primary))
            .background(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(Color.primary.opacity(0.07)), in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityValue(count > 0 ? "непрочитанных: \(count)" : "")
    }
}
