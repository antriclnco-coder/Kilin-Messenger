import SwiftUI

/// Панель фильтров и папок под поиском. Закреплена над списком
/// (`safeAreaBar`): не уезжает вместе с чатами, не прыгает на пустой папке
/// и сама докручивается до выбранной капсулы. Выделение переезжает
/// между капсулами, а не перекрашивает их.
struct ChatFilterBar: View {
    @Environment(AppModel.self) private var app
    var selection: ChatFilter
    var onSelect: (ChatFilter) -> Void
    var onEdit: (FolderEditorView.Start) -> Void
    var onReadAll: ([ChatSummary]) -> Void
    @State private var deleting: ChatFolder?
    @Namespace private var selectionSpace

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    chip(.all, title: L("Все"))
                    // Счётчики готовит `ChatListStore` — капсулы не перебирают чаты.
                    chip(.unread, title: L("Непрочитанные"), count: app.chatList.unreadChats)
                    chip(.personal, title: L("Личные"))
                    chip(.groups, title: L("Группы"))
                    // Каналов нет — и вкладки нет: у большинства людей их не будет.
                    if app.chatList.hasChannels {
                        chip(.channels, title: L("Каналы"))
                    }
                    ForEach(app.chatList.folders) { folder in
                        chip(.folder(folder.id), title: folder.label, count: app.chatList.folderUnread[folder.id] ?? 0)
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
        .sensoryFeedback(.selection, trigger: selection)
        .confirmationDialog(
            L("Удалить папку «%@»?", deleting?.name ?? ""),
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
        FilterChip(title: title, count: count, selected: selection == filter, namespace: selectionSpace) { onSelect(filter) }
            .id(filter)
    }

    @ViewBuilder
    private func folderMenu(_ folder: ChatFolder) -> some View {
        Button("Изменить папку", systemImage: "pencil") { onEdit(.folder(folder.id)) }
        let ids = Set(folder.chatIds)
        let unread = app.chatList.chats.filter { ids.contains($0.id) && $0.unread > 0 }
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
        .accessibilityLabel(empty ? L("Создать папку") : L("Настроить папки"))
    }
}

/// Капсула фильтра над списком чатов: выбранная — залита акцентом.
/// Заливка одна на всю панель (`matchedGeometryEffect`) и при смене
/// фильтра переезжает к новой капсуле.
struct FilterChip: View {
    var title: String
    var count = 0
    var selected: Bool
    var namespace: Namespace.ID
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
                        .contentTransition(.numericText(value: Double(count)))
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
            .background {
                if selected {
                    Capsule()
                        .fill(.tint)
                        .matchedGeometryEffect(id: "selection", in: namespace)
                } else {
                    Capsule()
                        .fill(Color.primary.opacity(0.07))
                }
            }
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityValue(count > 0 ? L("непрочитанных: %@", "\(count)") : "")
    }
}
