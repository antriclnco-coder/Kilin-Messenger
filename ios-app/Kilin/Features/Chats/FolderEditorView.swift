import SwiftUI

/// Папки чатов: список, создание, название, значок и состав. Сохраняется на
/// сервере целиком — те же папки видны в веб-версии. Всё правится в черновике
/// и уходит одной кнопкой «Сохранить».
struct FolderEditorView: View {
    /// С чего открыть редактор.
    enum Start: Identifiable, Equatable {
        /// Список папок.
        case list
        /// Сразу нужная папка (пустая папка → «Добавить чаты»).
        case folder(String)
        /// Новая папка; из меню чата — сразу с этим чатом внутри.
        case new(withChat: String?)

        var id: String {
            switch self {
            case .list: "list"
            case .folder(let id): "folder:" + id
            case .new(let chatId): "new:" + (chatId ?? "")
            }
        }
    }

    /// Ограничения сервера (`src/lib/chat-extras.ts`).
    static let limit = 10
    static let nameLimit = 24

    static let emoji = [
        "💼", "🏠", "❤️", "⭐", "🎓", "📚", "💬", "👨‍👩‍👧",
        "🏥", "💰", "🧾", "🛒", "✈️", "🎮", "🎵", "⚽",
        "🐶", "🍔", "☕", "🎉", "📷", "🛠️", "📌", "🔥",
    ]

    var start: Start = .list

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var draft: [ChatFolder] = []
    @State private var original: [ChatFolder] = []
    @State private var path: [String] = []
    /// Папки, созданные в этом сеансе: у них поле названия получает фокус.
    @State private var created: Set<String> = []
    @State private var reordering = false
    @State private var loaded = false
    @State private var saving = false
    @State private var failure: String?
    @State private var confirmDiscard = false

    private var hasChanges: Bool { draft != original }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                Section {
                    ForEach(draft) { folder in
                        NavigationLink(value: folder.id) {
                            FolderRow(folder: folder)
                        }
                    }
                    .onDelete { offsets in
                        withAnimation { draft.remove(atOffsets: offsets) }
                    }
                    .onMove { draft.move(fromOffsets: $0, toOffset: $1) }
                } header: {
                    if draft.count > 1 {
                        HStack {
                            Text("Ваши папки")
                            Spacer()
                            Button(reordering ? L("Готово") : L("Порядок")) {
                                withAnimation { reordering.toggle() }
                            }
                            .font(.subheadline.weight(.medium))
                            .textCase(nil)
                        }
                    }
                } footer: {
                    if draft.isEmpty {
                        Text("Разложите чаты по папкам — «Работа», «Семья», «Учёба». Папки появятся над списком чатов.")
                    } else {
                        Text("Смахните папку влево, чтобы удалить. Чаты при этом останутся.")
                    }
                }

                Section {
                    Button("Новая папка", systemImage: "folder.badge.plus") { addFolder(with: nil) }
                        .disabled(draft.count >= Self.limit)
                } footer: {
                    if draft.count >= Self.limit {
                        Text(L("Можно создать до %@ папок.", "\(Self.limit)"))
                    }
                }

                if let failure {
                    Section {
                        Label(failure, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(.red)
                    }
                }
            }
            .environment(\.editMode, .constant(reordering ? .active : .inactive))
            .navigationTitle("Папки")
            .navigationBarTitleDisplayMode(.inline)
            .navigationDestination(for: String.self) { id in
                FolderDetailView(
                    folder: binding(for: id),
                    chats: app.chatList.listed,
                    focusName: created.contains(id),
                    onDelete: { delete(id) }
                )
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена", role: .cancel) {
                        if hasChanges { confirmDiscard = true } else { dismiss() }
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if saving {
                        ProgressView()
                    } else {
                        Button("Сохранить") { Task { await save() } }
                            .disabled(!hasChanges)
                    }
                }
            }
            .confirmationDialog("Не сохранять изменения?", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("Не сохранять", role: .destructive) { dismiss() }
                Button("Продолжить редактирование", role: .cancel) {}
            }
        }
        // Смахнуть лист вниз — не значит молча потерять правки.
        .interactiveDismissDisabled(hasChanges)
        .onAppear(perform: load)
    }

    /// Сервер считает длину в UTF-16, как JavaScript, поэтому обрезаем по
    /// ней, но целыми символами — эмодзи не разрезается пополам.
    static func limitName(_ value: String) -> String {
        guard value.utf16.count > nameLimit else { return value }
        var result = ""
        for character in value {
            if result.utf16.count + character.utf16.count > nameLimit { break }
            result.append(character)
        }
        return result
    }

    private func load() {
        guard !loaded else { return }
        loaded = true
        draft = app.chatList.folders
        original = draft
        switch start {
        case .list:
            break
        case .folder(let id):
            if draft.contains(where: { $0.id == id }) { path = [id] }
        case .new(let chatId):
            addFolder(with: chatId)
        }
    }

    /// Изменения в папке по id: индекс в черновике меняется при удалении
    /// и перестановке, а экран папки ещё может быть открыт.
    private func binding(for id: String) -> Binding<ChatFolder> {
        Binding(
            get: { draft.first { $0.id == id } ?? ChatFolder(id: id, name: "", emoji: nil, chatIds: []) },
            set: { value in
                guard let index = draft.firstIndex(where: { $0.id == id }) else { return }
                draft[index] = value
            }
        )
    }

    private func addFolder(with chatId: String?) {
        guard draft.count < Self.limit else { return }
        let used = Set(draft.compactMap(\.emoji))
        let folder = ChatFolder(
            id: "f" + UUID().uuidString.prefix(8).lowercased(),
            name: "",
            emoji: Self.emoji.first { !used.contains($0) } ?? Self.emoji[0],
            chatIds: chatId.map { [$0] } ?? []
        )
        draft.append(folder)
        created.insert(folder.id)
        failure = nil
        path = [folder.id]
    }

    private func delete(_ id: String) {
        path = []
        withAnimation { draft.removeAll { $0.id == id } }
    }

    private func save() async {
        let cleaned = draft.map { folder -> ChatFolder in
            var copy = folder
            copy.name = folder.name.trimmingCharacters(in: .whitespacesAndNewlines)
            return copy
        }
        // Безымянную папку открываем: пусть сразу видно, что поправить.
        if let unnamed = cleaned.first(where: { $0.name.isEmpty }) {
            failure = L("У каждой папки должно быть название")
            path = [unnamed.id]
            return
        }
        saving = true
        defer { saving = false }
        do {
            try await app.chatList.saveFolders(cleaned)
            dismiss()
        } catch {
            failure = error.localizedDescription
        }
    }
}

/// Строка списка папок: значок, название, сколько чатов.
private struct FolderRow: View {
    var folder: ChatFolder

    var body: some View {
        HStack(spacing: 12) {
            Text(folder.emoji ?? "📁")
                .font(.title3)
                .frame(width: 36, height: 36)
                .background(Color.primary.opacity(0.07), in: .circle)
            VStack(alignment: .leading, spacing: 2) {
                Text(folder.name.isEmpty ? L("Без названия") : folder.name)
                    .foregroundStyle(folder.name.isEmpty ? .secondary : .primary)
                    .lineLimit(1)
                Text(Formatters.chatCount(folder.chatIds.count))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 2)
    }
}

/// Одна папка: название, значок и чаты в ней.
private struct FolderDetailView: View {
    @Binding var folder: ChatFolder
    var chats: [ChatSummary]
    var focusName: Bool
    var onDelete: () -> Void

    @State private var query = ""
    @State private var confirmDelete = false
    @FocusState private var nameFocused: Bool

    private var visibleChats: [ChatSummary] {
        let text = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !text.isEmpty else { return chats }
        return chats.filter { $0.displayName.lowercased().contains(text) }
    }

    var body: some View {
        List {
            Section {
                HStack(spacing: 12) {
                    Text(folder.emoji ?? "📁")
                        .font(.title2)
                        .frame(width: 44, height: 44)
                        .background(TintShapeStyle.tint.opacity(0.15), in: .circle)
                        .accessibilityHidden(true)
                    TextField("Название, например «Работа»", text: $folder.name)
                        .font(.body.weight(.medium))
                        .focused($nameFocused)
                        .submitLabel(.done)
                        .onChange(of: folder.name) { _, value in
                            let limited = FolderEditorView.limitName(value)
                            if limited != value { folder.name = limited }
                        }
                }
                .padding(.vertical, 2)
            }

            Section("Значок") {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 44), spacing: 6)], spacing: 6) {
                    ForEach(FolderEditorView.emoji, id: \.self) { emoji in
                        let selected = folder.emoji == emoji
                        Button {
                            folder.emoji = emoji
                        } label: {
                            Text(emoji)
                                .font(.title2)
                                .frame(width: 44, height: 44)
                                .background(selected ? AnyShapeStyle(TintShapeStyle.tint.opacity(0.2)) : AnyShapeStyle(Color.clear), in: .circle)
                                .overlay(Circle().strokeBorder(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(Color.clear), lineWidth: 2))
                                .contentShape(.circle)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }
                .padding(.vertical, 4)
            }

            Section {
                if visibleChats.isEmpty {
                    Text(chats.isEmpty ? L("Чатов пока нет") : L("Ничего не найдено"))
                        .foregroundStyle(.secondary)
                }
                ForEach(visibleChats) { chat in
                    let included = folder.chatIds.contains(chat.id)
                    Button {
                        if included {
                            folder.chatIds.removeAll { $0 == chat.id }
                        } else {
                            folder.chatIds.append(chat.id)
                        }
                    } label: {
                        HStack(spacing: 12) {
                            ChatAvatar(chat: chat, size: 36)
                            Text(chat.displayName)
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                            Spacer()
                            Image(systemName: included ? "checkmark.circle.fill" : "circle")
                                .font(.title3)
                                .foregroundStyle(included ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
                                .contentTransition(.symbolEffect(.replace))
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(included ? .isSelected : [])
                }
            } header: {
                HStack {
                    Text("Чаты в папке")
                    Spacer()
                    if !folder.chatIds.isEmpty {
                        Text(L("выбрано %@", "\(folder.chatIds.count)"))
                            .textCase(nil)
                            .monospacedDigit()
                    }
                }
            }

            Section {
                Button("Удалить папку", systemImage: "trash", role: .destructive) { confirmDelete = true }
            }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .automatic), prompt: L("Найти чат"))
        .navigationTitle(folder.name.isEmpty ? L("Новая папка") : folder.name)
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Удалить папку?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Удалить папку", role: .destructive, action: onDelete)
        } message: {
            Text("Чаты останутся на месте — пропадёт только папка.")
        }
        .task {
            guard focusName, folder.name.isEmpty else { return }
            // Фокус сразу после появления экрана теряется во время перехода.
            try? await Task.sleep(for: .milliseconds(450))
            nameFocused = true
        }
    }
}
