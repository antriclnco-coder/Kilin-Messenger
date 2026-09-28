import SwiftUI

/// Быстрые фильтры над списком и свои папки (общие с веб-версией).
enum ChatFilter: Hashable {
    case all, unread, personal, groups
    case folder(String)

    /// Строка для `@SceneStorage`: выбранная папка переживает перезапуск.
    var storageKey: String {
        switch self {
        case .all: "all"
        case .unread: "unread"
        case .personal: "personal"
        case .groups: "groups"
        case .folder(let id): "folder:" + id
        }
    }

    init(storageKey: String) {
        switch storageKey {
        case "unread": self = .unread
        case "personal": self = .personal
        case "groups": self = .groups
        default:
            if storageKey.hasPrefix("folder:") {
                self = .folder(String(storageKey.dropFirst("folder:".count)))
            } else {
                self = .all
            }
        }
    }
}

extension ChatFolder {
    /// «💼 Работа» — для капсулы, меню и заголовков.
    var label: String {
        [emoji, name].compactMap { $0 }.joined(separator: " ")
    }
}

struct ChatListView: View {
    /// Список — левая колонка на iPad и Mac: чат открывается справа, а не поверх.
    var isSidebar = false

    @Environment(AppModel.self) private var app
    @State private var showNewChat = false
    @State private var filter = ""
    @SceneStorage("chats.filter") private var storedFilter = ChatFilter.all.storageKey
    @State private var folderEditor: FolderEditorView.Start?
    /// Режим «Изменить»: выбор нескольких чатов, как в Telegram.
    @State private var isSelecting = false
    @State private var selection: Set<String> = []

    private var chatFilter: ChatFilter { ChatFilter(storageKey: storedFilter) }

    private func select(_ value: ChatFilter) {
        guard value != chatFilter else { return }
        withAnimation(.snappy) { storedFilter = value.storageKey }
    }

    private var activeFolder: ChatFolder? {
        guard case .folder(let id) = chatFilter else { return nil }
        return app.chatList.folders.first { $0.id == id }
    }

    private var isSearching: Bool {
        !filter.trimmingCharacters(in: .whitespaces).isEmpty
    }

    /// Открытый справа чат (iPad, Mac) — подсвечивается в списке.
    private var selectedChatId: String? {
        if case .chat(let id)? = app.chatPath.first { return id }
        return nil
    }

    private var chats: [ChatSummary] {
        let all = app.chatList.listed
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
            .sheet(isPresented: $showNewChat) {
                NewChatView()
                    .environment(app)
            }
            .sheet(item: $folderEditor) { start in
                FolderEditorView(start: start)
                    .environment(app)
            }
            .onChange(of: app.chatList.folders, initial: true) { _, folders in
                // Папку удалили (здесь или в вебе) — возвращаемся ко всем чатам.
                if app.chatList.loaded, case .folder(let id) = chatFilter, !folders.contains(where: { $0.id == id }) {
                    storedFilter = ChatFilter.all.storageKey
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
                    .keyboardShortcut("n", modifiers: .command)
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

    /// Гасит счётчики сразу, отметку на сервере отправляет следом.
    private func markRead(_ targets: [ChatSummary]) {
        let unread = targets.filter { $0.unread > 0 }
        for chat in unread { app.chatList.markRead(chat.id) }
        Task {
            for chat in unread {
                _ = try? await app.api.messages(chat.id, markRead: true, limit: 1)
            }
        }
    }

    /// Ничего не выбрано — читаем все чаты.
    private func readSelected() {
        markRead(selection.isEmpty ? app.chatList.chats : selectedChats)
        setSelecting(false)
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
        } else {
            // Один и тот же список при любом фильтре: панель папок не
            // перестраивается и не теряет прокрутку, пустое состояние — поверх.
            chatList
                .safeAreaBar(edge: .top) {
                    if !isSearching {
                        ChatFilterBar(
                            selection: chatFilter,
                            onSelect: select,
                            onEdit: { folderEditor = $0 },
                            onReadAll: markRead
                        )
                    }
                }
                .overlay { emptyState }
        }
    }

    @ViewBuilder
    private var emptyState: some View {
        if chats.isEmpty {
            if isSearching {
                ContentUnavailableView.search(text: filter)
            } else if chatFilter == .all {
                ContentUnavailableView {
                    Label("Пока пусто", systemImage: "bubble.left.and.bubble.right")
                } description: {
                    Text("Найдите друзей по имени и начните переписку.")
                } actions: {
                    Button("Новый чат") { showNewChat = true }
                        .buttonStyle(.glassProminent)
                }
            } else if let folder = activeFolder {
                ContentUnavailableView {
                    Label("В папке пока пусто", systemImage: "folder")
                } description: {
                    Text("Добавьте в «\(folder.name)» нужные чаты.")
                } actions: {
                    Button("Добавить чаты") { folderEditor = .folder(folder.id) }
                        .buttonStyle(.glassProminent)
                }
            } else if chatFilter == .unread {
                ContentUnavailableView(
                    "Всё прочитано",
                    systemImage: "checkmark.message",
                    description: Text("Новых сообщений нет.")
                )
            } else {
                ContentUnavailableView(
                    "Здесь пока пусто",
                    systemImage: "tray",
                    description: Text("Подходящих чатов пока нет.")
                )
            }
        }
    }

    private var chatList: some View {
        List {
            ForEach(chats) { chat in
                row(for: chat)
                .listRowInsets(EdgeInsets(top: 0, leading: ChatRow.inset, bottom: 0, trailing: ChatRow.inset))
                .listRowSeparator(.hidden)
                .listRowBackground(isSidebar ? sidebarHighlight(for: chat) : nil)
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
                            markRead([chat])
                        } label: {
                            Label("Прочитано", systemImage: "checkmark.message")
                        }
                        .tint(.blue)
                    }
                }
                .contextMenu { contextMenu(for: chat) }
            }
        }
        .listStyle(.plain)
        .refreshable { await app.chatList.refresh() }
    }

    @ViewBuilder
    private func contextMenu(for chat: ChatSummary) -> some View {
        Button(chat.pinned ? "Открепить" : "Закрепить вверху", systemImage: chat.pinned ? "pin.slash" : "pin") {
            Task { await app.chatList.setPinned(chat.id, !chat.pinned) }
        }
        Menu("В папку", systemImage: "folder") {
            ForEach(app.chatList.folders) { folder in
                Toggle(isOn: Binding(
                    get: { folder.chatIds.contains(chat.id) },
                    set: { _ in Task { await app.chatList.toggle(chat.id, in: folder.id) } }
                )) {
                    Text(folder.label)
                }
            }
            if app.chatList.folders.count < FolderEditorView.limit {
                Button("Новая папка…", systemImage: "folder.badge.plus") {
                    folderEditor = .new(withChat: chat.id)
                }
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

    /// Подсветка открытого чата в левой колонке.
    private func sidebarHighlight(for chat: ChatSummary) -> some View {
        RoundedRectangle(cornerRadius: 16, style: .continuous)
            .fill(TintShapeStyle.tint.opacity(!isSelecting && selectedChatId == chat.id ? 0.16 : 0))
            .padding(.horizontal, 6)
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
        } else if isSidebar {
            // Две колонки: чат заменяет правую часть целиком, а не ложится
            // поверх списка, поэтому вместо ссылки — кнопка.
            let selected = selectedChatId == chat.id
            Button { app.chatPath = [.chat(chat.id)] } label: {
                ChatRow(chat: chat, showsDivider: divider && !selected)
                    // Курсор на iPad и Mac подсвечивает строку.
                    .contentShape(.hoverEffect, .rect(cornerRadius: 16))
                    .hoverEffect(.highlight)
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(selected ? .isSelected : [])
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

/// Панель фильтров и папок под поиском. Закреплена над списком
/// (`safeAreaBar`): не уезжает вместе с чатами, не прыгает на пустой папке
/// и сама докручивается до выбранной капсулы.
private struct ChatFilterBar: View {
    @Environment(AppModel.self) private var app
    var selection: ChatFilter
    var onSelect: (ChatFilter) -> Void
    var onEdit: (FolderEditorView.Start) -> Void
    var onReadAll: ([ChatSummary]) -> Void
    @State private var deleting: ChatFolder?

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    chip(.all, title: "Все")
                    chip(.unread, title: "Непрочитанные", count: unreadCount { _ in true })
                    chip(.personal, title: "Личные")
                    chip(.groups, title: "Группы")
                    ForEach(app.chatList.folders) { folder in
                        chip(.folder(folder.id), title: folder.label, count: unreadCount { folder.chatIds.contains($0.id) })
                            .contextMenu { folderMenu(folder) }
                    }
                    editButton
                }
                .padding(.horizontal, ChatRow.inset)
                .padding(.vertical, 6)
            }
            .scrollIndicators(.hidden)
            .onChange(of: selection, initial: true) { _, value in
                withAnimation(.snappy) { proxy.scrollTo(value, anchor: .center) }
            }
        }
        .confirmationDialog(
            "Удалить папку «\(deleting?.name ?? "")»?",
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible,
            presenting: deleting
        ) { folder in
            Button("Удалить папку", role: .destructive) {
                Task { await app.chatList.deleteFolder(folder.id) }
            }
        } message: { _ in
            Text("Чаты останутся на месте — пропадёт только папка.")
        }
    }

    private func chip(_ filter: ChatFilter, title: String, count: Int = 0) -> some View {
        FilterChip(title: title, count: count, selected: selection == filter) { onSelect(filter) }
            .id(filter)
    }

    /// Непрочитанные чаты без выключенного звука — как счётчик на вкладке.
    private func unreadCount(_ include: (ChatSummary) -> Bool) -> Int {
        app.chatList.chats.reduce(0) { $0 + (include($1) && $1.unread > 0 && !$1.muted ? 1 : 0) }
    }

    @ViewBuilder
    private func folderMenu(_ folder: ChatFolder) -> some View {
        Button("Изменить папку", systemImage: "pencil") { onEdit(.folder(folder.id)) }
        let unread = app.chatList.chats.filter { folder.chatIds.contains($0.id) && $0.unread > 0 }
        if !unread.isEmpty {
            Button("Прочитать все", systemImage: "checkmark.message") { onReadAll(unread) }
        }
        Button("Удалить папку", systemImage: "trash", role: .destructive) { deleting = folder }
    }

    /// Нет папок — заметная кнопка «Папка», есть — значок настройки.
    private var editButton: some View {
        let empty = app.chatList.folders.isEmpty
        return Button {
            onEdit(empty ? .new(withChat: nil) : .list)
        } label: {
            Group {
                if empty {
                    Label("Папка", systemImage: "plus")
                } else {
                    Image(systemName: "slider.horizontal.3")
                }
            }
            .font(.subheadline.weight(.medium))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 12)
            .frame(minHeight: FilterChip.height)
            .overlay(Capsule().strokeBorder(Color.primary.opacity(0.14), lineWidth: 1))
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(empty ? "Создать папку" : "Настроить папки")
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
                        if chat.isAssistant || chat.isSystem { VerifiedBadge() }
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

    /// Одна высота у капсул и кнопки настройки папок.
    static let height: CGFloat = 34

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title).lineLimit(1)
                if count > 0 {
                    Text(count > 99 ? "99+" : "\(count)")
                        .font(.caption2.weight(.bold).monospacedDigit())
                        .padding(.horizontal, 6)
                        .frame(minWidth: 18, minHeight: 18)
                        .background(selected ? AnyShapeStyle(Color.white.opacity(0.25)) : AnyShapeStyle(.tint), in: .capsule)
                        .foregroundStyle(.white)
                }
            }
            .font(.subheadline.weight(selected ? .semibold : .medium))
            .padding(.horizontal, 14)
            .frame(minHeight: Self.height)
            .foregroundStyle(selected ? AnyShapeStyle(Color.white) : AnyShapeStyle(.primary))
            .background(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(Color.primary.opacity(0.07)), in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityValue(count > 0 ? "непрочитанных: \(count)" : "")
    }
}
