import SwiftUI

/// Быстрые фильтры над списком и свои папки (общие с веб-версией).
enum ChatFilter: Hashable {
    case all, unread, personal, groups, channels
    case folder(String)

    /// Строка для `@SceneStorage`: выбранная папка переживает перезапуск.
    var storageKey: String {
        switch self {
        case .all: "all"
        case .unread: "unread"
        case .personal: "personal"
        case .groups: "groups"
        case .channels: "channels"
        case .folder(let id): "folder:" + id
        }
    }

    init(storageKey: String) {
        switch storageKey {
        case "unread": self = .unread
        case "personal": self = .personal
        case "groups": self = .groups
        case "channels": self = .channels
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
    @AppStorage(ChatRow.compactKey) private var compact = false
    @State private var folderEditor: FolderEditorView.Start?
    /// Режим «Изменить»: выбор нескольких чатов, как в Telegram.
    @State private var isSelecting = false
    @State private var selection: Set<String> = []
    /// Лёгкая вибрация на закрепление, звук и «прочитано».
    @State private var feedback = 0
    /// Поиск по сообщениям всех чатов (сервер), пока в строке поиска есть текст.
    @State private var messageHits: [GlobalSearchHit] = []
    @State private var searchingMessages = false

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

    /// Чаты под фильтр или поиск. Считается один раз за перерисовку
    /// (в `body`) и передаётся дальше: раньше это было вычисляемое свойство,
    /// и каждая строка пересчитывала весь список заново.
    private func visibleChats() -> [ChatSummary] {
        let all = app.chatList.listed
        let query = filter.trimmingCharacters(in: .whitespaces)
        // Во время поиска фильтр не действует: ищем по всем чатам.
        // Без учёта регистра и «ё»/«е».
        guard query.isEmpty else {
            return all.filter {
                $0.displayName.localizedStandardContains(query) || ($0.lastMessage?.text.localizedStandardContains(query) ?? false)
            }
        }
        switch chatFilter {
        case .all: return all
        case .unread: return all.filter { $0.unread > 0 }
        case .personal: return all.filter { $0.kind == .dm }
        case .groups: return all.filter { $0.kind == .group }
        case .channels: return all.filter { $0.kind == .channel }
        case .folder:
            guard let folder = activeFolder else { return all }
            let ids = Set(folder.chatIds)
            return all.filter { ids.contains($0.id) }
        }
    }

    var body: some View {
        let chats = visibleChats()
        content(chats)
            // Заголовок нужен для кнопки «назад» и VoiceOver; на экране
            // его место занимает `ChatListStatus`.
            .navigationTitle("Чаты")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $filter, placement: .navigationBarDrawer(displayMode: .always), prompt: L("Поиск"))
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
                guard !selection.isEmpty else { return }
                let ids = Set(chats.map(\.id))
                if !selection.isSubset(of: ids) { selection.formIntersection(ids) }
            }
            .sensoryFeedback(.impact(weight: .light), trigger: feedback)
            // Сообщения ищем на сервере — с паузой в наборе, чтобы не слать запрос на каждую букву.
            .task(id: filter) { await searchMessages() }
    }

    private func searchMessages() async {
        let query = filter.trimmingCharacters(in: .whitespaces)
        guard query.count >= 2 else {
            messageHits = []
            searchingMessages = false
            return
        }
        searchingMessages = true
        try? await Task.sleep(for: .milliseconds(350))
        guard !Task.isCancelled else { return }
        let hits = (try? await app.api.searchAll(query)) ?? []
        guard !Task.isCancelled else { return }
        messageHits = hits
        searchingMessages = false
    }

    // MARK: Панель

    @ToolbarContentBuilder
    private var toolbarItems: some ToolbarContent {
        if isSelecting || !app.chatList.chats.isEmpty {
            ToolbarItem(placement: .topBarLeading) {
                Button(isSelecting ? L("Готово") : L("Изменить")) { setSelecting(!isSelecting) }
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

    private func togglePinned(_ chat: ChatSummary) {
        feedback += 1
        Task { await app.chatList.setPinned(chat.id, !chat.pinned) }
    }

    private func toggleMuted(_ chat: ChatSummary) {
        feedback += 1
        Task { await app.chatList.setMuted(chat.id, !chat.muted) }
    }

    /// Гасит счётчики сразу, отметку на сервере отправляет следом.
    private func markRead(_ targets: [ChatSummary]) {
        let unread = targets.filter { $0.unread > 0 }
        if !unread.isEmpty { feedback += 1 }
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
    private func content(_ chats: [ChatSummary]) -> some View {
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
                ChatListSkeleton(compact: compact)
            }
        } else {
            // Один и тот же список при любом фильтре: панель папок не
            // перестраивается и не теряет прокрутку, пустое состояние — поверх.
            chatList(chats)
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
                .overlay {
                    // При поиске «ничего не нашлось» — только если нет и сообщений.
                    emptyState(isEmpty: chats.isEmpty && (!isSearching || (messageHits.isEmpty && !searchingMessages)))
                }
        }
    }

    @ViewBuilder
    private func emptyState(isEmpty: Bool) -> some View {
        if isEmpty {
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
                    Text(L("Добавьте в «%@» нужные чаты.", "\(folder.name)"))
                } actions: {
                    Button("Добавить чаты") { folderEditor = .folder(folder.id) }
                        .buttonStyle(.glassProminent)
                }
            } else if chatFilter == .unread {
                ContentUnavailableView(
                    L("Всё прочитано"),
                    systemImage: "checkmark.message",
                    description: Text("Новых сообщений нет.")
                )
            } else {
                ContentUnavailableView(
                    L("Здесь пока пусто"),
                    systemImage: "tray",
                    description: Text("Подходящих чатов пока нет.")
                )
            }
        }
    }

    private func chatList(_ chats: [ChatSummary]) -> some View {
        let drafts = app.chatList.drafts
        let lastId = chats.last?.id
        // Закреплённые идут первыми и отделены фоном — разделитель под
        // последним из них не нужен.
        let lastPinnedId = chats.last(where: \.pinned)?.id
        return List {
            ForEach(chats) { chat in
                row(for: chat, draft: drafts[chat.id], divider: chat.id != lastId && chat.id != lastPinnedId)
                .listRowInsets(EdgeInsets(top: 0, leading: ChatRow.inset, bottom: 0, trailing: ChatRow.inset))
                .listRowSeparator(.hidden)
                .listRowBackground(rowBackground(for: chat))
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    Button {
                        toggleMuted(chat)
                    } label: {
                        Label(chat.muted ? L("Со звуком") : L("Без звука"), systemImage: chat.muted ? "bell" : "bell.slash")
                    }
                    .tint(.indigo)
                }
                .swipeActions(edge: .leading) {
                    Button {
                        togglePinned(chat)
                    } label: {
                        Label(chat.pinned ? L("Открепить") : L("Закрепить"), systemImage: chat.pinned ? "pin.slash" : "pin")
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
            if isSearching, !messageHits.isEmpty || searchingMessages {
                Section {
                    ForEach(messageHits) { hit in
                        Button { app.openMessage(hit) } label: {
                            GlobalSearchRow(hit: hit, query: filter.trimmingCharacters(in: .whitespaces))
                        }
                        .buttonStyle(ChatRowButtonStyle())
                        .listRowInsets(EdgeInsets(top: 0, leading: ChatRow.inset, bottom: 0, trailing: ChatRow.inset))
                        .listRowSeparator(.hidden)
                    }
                    if searchingMessages && messageHits.isEmpty {
                        ProgressView()
                            .frame(maxWidth: .infinity)
                            .listRowSeparator(.hidden)
                    }
                } header: {
                    Text("Сообщения")
                }
            }
        }
        .listStyle(.plain)
        .refreshable { await app.chatList.refresh() }
    }

    @ViewBuilder
    private func contextMenu(for chat: ChatSummary) -> some View {
        Button(chat.pinned ? L("Открепить") : L("Закрепить вверху"), systemImage: chat.pinned ? "pin.slash" : "pin") {
            togglePinned(chat)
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
        if chat.unread > 0 {
            Button("Прочитано", systemImage: "checkmark.message") { markRead([chat]) }
        }
        Button(chat.muted ? L("Включить звук") : L("Без звука"), systemImage: chat.muted ? "bell" : "bell.slash") {
            toggleMuted(chat)
        }
        if chat.isPersonal {
            Button("Позвонить", systemImage: "phone") { app.call(chat) }
            Button("Профиль", systemImage: "person.crop.circle") {
                app.chatPath.append(.profile(chat.name))
            }
        }
    }

    /// Фон строки нужен закреплённым и левой колонке (подсветка открытого
    /// чата); остальным — системный, с подсветкой нажатия.
    private func rowBackground(for chat: ChatSummary) -> ChatRowBackground? {
        guard chat.pinned || isSidebar else { return nil }
        return ChatRowBackground(
            pinned: chat.pinned,
            highlighted: isSidebar && !isSelecting && selectedChatId == chat.id
        )
    }

    /// Обычно строка открывает чат; в режиме «Изменить» — отмечает его.
    @ViewBuilder
    private func row(for chat: ChatSummary, draft: String?, divider: Bool) -> some View {
        if isSelecting {
            let selected = selection.contains(chat.id)
            Button { toggleSelection(chat.id) } label: {
                HStack(spacing: 12) {
                    SelectionMark(selected: selected)
                    ChatRow(chat: chat, draft: draft, showsDivider: divider, compact: compact)
                        .equatable()
                }
                .contentShape(.rect)
            }
            .buttonStyle(ChatRowButtonStyle())
            .accessibilityAddTraits(selected ? .isSelected : [])
            .transition(.move(edge: .leading).combined(with: .opacity))
        } else if isSidebar {
            // Две колонки: чат заменяет правую часть целиком, а не ложится
            // поверх списка, поэтому вместо ссылки — кнопка.
            let selected = selectedChatId == chat.id
            Button { app.chatPath = [.chat(chat.id)] } label: {
                ChatRow(chat: chat, draft: draft, showsDivider: divider && !selected, compact: compact)
                    .equatable()
                    // Курсор на iPad и Mac подсвечивает строку.
                    .contentShape(.hoverEffect, .rect(cornerRadius: 16))
                    .hoverEffect(.highlight)
            }
            .buttonStyle(ChatRowButtonStyle())
            .accessibilityAddTraits(selected ? .isSelected : [])
        } else {
            // Ссылка прозрачная — без системной стрелки справа.
            ChatRow(chat: chat, draft: draft, showsDivider: divider, compact: compact)
                .equatable()
                .background {
                    NavigationLink(value: ChatRoute.chat(chat.id)) { EmptyView() }
                        .opacity(0)
                }
        }
    }
}

/// Найденное сообщение в поиске по всем чатам: чат, время, автор и кусок
/// текста с выделенным совпадением.
private struct GlobalSearchRow: View {
    var hit: GlobalSearchHit
    var query: String

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline) {
                Label {
                    Text(hit.chatName).lineLimit(1)
                } icon: {
                    Image(systemName: hit.chatKind == .group ? "person.2" : hit.chatKind == .channel ? "megaphone" : "bubble.left")
                        .foregroundStyle(.secondary)
                }
                .font(.subheadline.weight(.semibold))
                Spacer(minLength: 8)
                Text(Formatters.listStamp(hit.date))
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            Text(snippet)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .lineLimit(2)
        }
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }

    private var author: String? {
        if hit.isOwn { return L("Вы") }
        return hit.chatKind == .group ? hit.sender : nil
    }

    /// Совпадение — жирным и цветом акцента.
    private var snippet: AttributedString {
        var text = AttributedString((author.map { "\($0): " } ?? "") + hit.text)
        if !query.isEmpty, let range = text.range(of: query, options: [.caseInsensitive, .diacriticInsensitive]) {
            text[range].font = .subheadline.weight(.semibold)
            text[range].foregroundColor = .primary
        }
        return text
    }
}
