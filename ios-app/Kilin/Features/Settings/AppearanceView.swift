import SwiftUI

/// «Настройки → Оформление»: светлая/тёмная тема, иконка приложения, выбор темы чата, свои темы.
struct AppearanceView: View {
    @Environment(ThemeStore.self) private var themes
    @State private var editing: ChatTheme?
    @State private var deleting: ChatTheme?
    @AppStorage(ChatRow.compactKey) private var compactChatList = false

    private let columns = [GridItem(.adaptive(minimum: 104), spacing: 12)]

    var body: some View {
        @Bindable var themes = themes

        List {
            Section {
                ChatPreview(theme: themes.current)
                    .listRowInsets(EdgeInsets())
            }

            Section("Тема приложения") {
                Picker("Тема приложения", selection: $themes.appearance) {
                    ForEach(AppearanceMode.allCases) { mode in
                        Text(mode.title).tag(mode)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
            }

            Section {
                Toggle("Компактный список чатов", isOn: $compactChatList)
            } footer: {
                Text("Аватарки меньше, превью сообщения — в одну строку: на экран помещается больше чатов.")
            }

            AppIconSection()

            Section {
                LazyVGrid(columns: columns, spacing: 12) {
                    ForEach(ChatTheme.presets) { theme in
                        card(theme)
                    }
                }
                .padding(.vertical, 6)
            } header: {
                Text("Темы чата")
            }

            Section {
                if !themes.customThemes.isEmpty {
                    LazyVGrid(columns: columns, spacing: 12) {
                        ForEach(themes.customThemes) { theme in
                            card(theme)
                                .contextMenu {
                                    Button("Изменить", systemImage: "pencil") { editing = theme }
                                    Button("Дублировать", systemImage: "plus.square.on.square") {
                                        editing = .draft(from: theme)
                                    }
                                    Button("Удалить", systemImage: "trash", role: .destructive) { deleting = theme }
                                }
                        }
                    }
                    .padding(.vertical, 6)
                }
                Button("Создать свою тему", systemImage: "paintpalette") {
                    editing = .draft(from: themes.current)
                }
            } header: {
                Text("Мои темы")
            } footer: {
                Text("Свои цвета пузырей, градиенты и обои. Долгое нажатие на тему — изменить или удалить. Темы хранятся только на этом iPhone.")
            }
        }
        .navigationTitle("Оформление")
        .navigationBarTitleDisplayMode(.inline)
        .animation(.snappy, value: themes.current)
        .sheet(item: $editing) { theme in
            ThemeEditorView(theme: theme)
                .environment(themes)
        }
        .confirmationDialog(
            L("Удалить тему «%@»?", deleting?.name ?? ""),
            isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible,
            presenting: deleting
        ) { theme in
            Button("Удалить", role: .destructive) { themes.delete(theme) }
        }
    }

    private func card(_ theme: ChatTheme) -> some View {
        ThemeCard(theme: theme, selected: theme.id == themes.current.id) {
            themes.select(theme)
        }
    }
}

/// Миниатюра темы: обои и два пузыря.
private struct ThemeCard: View {
    var theme: ChatTheme
    var selected: Bool
    var onSelect: () -> Void

    var body: some View {
        Button(action: onSelect) {
            VStack(spacing: 6) {
                ZStack {
                    ChatWallpaper(theme: theme)
                    VStack(spacing: 5) {
                        bubble(own: false, width: 44)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        bubble(own: true, width: 52)
                            .frame(maxWidth: .infinity, alignment: .trailing)
                        bubble(own: true, width: 34)
                            .frame(maxWidth: .infinity, alignment: .trailing)
                    }
                    .padding(8)
                }
                .frame(height: 96)
                .clipShape(.rect(cornerRadius: 14))
                .overlay {
                    RoundedRectangle(cornerRadius: 14)
                        .strokeBorder(selected ? theme.accentColor : Color.primary.opacity(0.1), lineWidth: selected ? 3 : 1)
                }
                .overlay(alignment: .topTrailing) {
                    if selected {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.body)
                            .symbolRenderingMode(.palette)
                            .foregroundStyle(.white, theme.accentColor)
                            .padding(5)
                            .transition(.scale.combined(with: .opacity))
                    }
                }

                Text(theme.name)
                    .font(.caption.weight(selected ? .semibold : .regular))
                    .lineLimit(1)
                    .foregroundStyle(.primary)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L("Тема %@", "\(theme.name)"))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .sensoryFeedback(.selection, trigger: selected) { _, new in new }
    }

    private func bubble(own: Bool, width: CGFloat) -> some View {
        let radius = theme.bubbleRadius / 2
        return RoundedRectangle(cornerRadius: radius, style: .continuous)
            .fill(own ? theme.outgoingFill : theme.incomingFill)
            .frame(width: width, height: 14)
    }
}

/// Живой пример переписки в выбранной теме — сверху экрана оформления и редактора.
struct ChatPreview: View {
    var theme: ChatTheme

    var body: some View {
        VStack(spacing: 4) {
            PreviewBubble(theme: theme, own: false, first: true, last: true, text: L("Привет! Как тебе новая тема? 🎨"))
            PreviewBubble(theme: theme, own: true, first: true, last: false, text: L("Огонь 🔥"))
            PreviewBubble(theme: theme, own: true, first: false, last: true, text: L("Сделал себе градиент как на закате"))
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 18)
        .frame(maxWidth: .infinity)
        .background { ChatWallpaper(theme: theme) }
        .clipped()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L("Пример переписки в теме %@", "\(theme.name)"))
    }
}

private struct PreviewBubble: View {
    var theme: ChatTheme
    var own: Bool
    var first: Bool
    var last: Bool
    var text: String

    var body: some View {
        HStack {
            if own { Spacer(minLength: 48) }
            let shape = MessageRow.bubbleShape(own: own, first: first, last: last, radius: theme.bubbleRadius)
            HStack(alignment: .lastTextBaseline, spacing: 8) {
                Text(text)
                Text("12:30")
                    .font(.caption2.monospacedDigit())
                    .opacity(0.7)
            }
            .font(.callout)
            .foregroundStyle(own ? theme.outgoingText : theme.incomingText)
            .padding(.horizontal, 12)
            .padding(.vertical, 7)
            .background(shape.fill(own ? theme.outgoingFill : theme.incomingFill))
            if !own { Spacer(minLength: 48) }
        }
    }
}
