import SwiftUI

/// Конструктор своей темы: пузыри, градиенты, обои, акцент, скругление.
/// Пример переписки сверху меняется вживую.
struct ThemeEditorView: View {
    @Environment(ThemeStore.self) private var themes
    @Environment(\.dismiss) private var dismiss
    @State private var theme: ChatTheme

    init(theme: ChatTheme) {
        _theme = State(initialValue: theme)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ChatPreview(theme: theme)
                        .listRowInsets(EdgeInsets())
                        .animation(.snappy, value: theme)
                }

                Section("Название") {
                    TextField("Моя тема", text: $theme.name)
                }

                Section {
                    ColorStops(colors: $theme.outgoing, label: L("Цвет"))
                    if theme.outgoing.count > 1 {
                        LabeledContent("Направление") {
                            Slider(value: $theme.outgoingAngle, in: 0...360, step: 15)
                                .frame(maxWidth: 200)
                        }
                        .accessibilityValue(L("%@ градусов", "\(Int(theme.outgoingAngle))"))
                    }
                    presets
                } header: {
                    Text("Мои сообщения")
                } footer: {
                    Text("Один цвет — заливка, два-три — градиент. Цвет текста подберётся сам.")
                }

                Section("Сообщения собеседника") {
                    Toggle("Стандартный (белый)", isOn: incomingIsSystem)
                    if theme.incoming != nil {
                        ColorPicker(L("Цвет"), selection: incomingColor, supportsOpacity: false)
                    }
                }

                Section("Обои чата") {
                    Picker("Обои", selection: $theme.wallpaper) {
                        ForEach(WallpaperStyle.allCases) { style in
                            Text(style.title).tag(style)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()

                    if theme.wallpaper != .system {
                        ColorStops(colors: $theme.wallpaperColors, label: L("Цвет"), maxCount: theme.wallpaper == .solid ? 1 : ChatTheme.maxStops)
                    }
                }

                Section {
                    ColorPicker(L("Акцент"), selection: accentColor, supportsOpacity: false)
                    LabeledContent("Скругление") {
                        Slider(value: $theme.bubbleRadius, in: ChatTheme.radiusRange, step: 1)
                            .frame(maxWidth: 200)
                    }
                    .accessibilityValue(L("%@ точек", "\(Int(theme.bubbleRadius))"))
                } header: {
                    Text("Детали")
                } footer: {
                    Text("Акцент — кнопка отправки, ссылки, счётчики непрочитанных.")
                }
            }
            .navigationTitle(isNew ? L("Новая тема") : L("Изменить тему"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена", role: .cancel) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Готово") {
                        themes.save(theme)
                        dismiss()
                    }
                }
            }
            .onChange(of: theme.wallpaper) { _, style in
                if style == .solid, theme.wallpaperColors.count > 1 {
                    theme.wallpaperColors = [theme.wallpaperColors[0]]
                } else if style != .system, theme.wallpaperColors.isEmpty {
                    theme.wallpaperColors = ["#e0e7ff", "#fbcfe8"]
                }
            }
        }
    }

    private var isNew: Bool { !themes.customThemes.contains { $0.id == theme.id } }

    /// Готовые градиенты одним касанием — те же, что у аватарок, и ещё пара.
    private var presets: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
                ForEach(Array(Self.gradientPresets.enumerated()), id: \.offset) { _, stops in
                    Button {
                        theme.outgoing = stops
                        theme.accent = stops.last
                    } label: {
                        Circle()
                            .fill(LinearGradient(colors: stops.map(Color.init(hex:)), startPoint: .topLeading, endPoint: .bottomTrailing))
                            .frame(width: 34, height: 34)
                            .overlay(Circle().strokeBorder(theme.outgoing == stops ? Color.primary : .clear, lineWidth: 2))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Готовый градиент")
                }
            }
            .padding(.vertical, 2)
        }
    }

    private static let gradientPresets: [[String]] = Palette.gradients.map { [$0.0, $0.1] } + [
        ["#8b5cf6", "#ec4899", "#f97316"],
        ["#0f2027", "#2c5364"],
        ["#ff9a9e", "#fecfef"],
        ["#a1c4fd", "#c2e9fb"],
        ["#f6d365", "#fda085"],
    ]

    // MARK: Привязки цветов

    private var accentColor: Binding<Color> {
        Binding(
            get: { theme.accentColor },
            set: { theme.accent = $0.hexString }
        )
    }

    private var incomingIsSystem: Binding<Bool> {
        Binding(
            get: { theme.incoming == nil },
            set: { theme.incoming = $0 ? nil : "#eef2ff" }
        )
    }

    private var incomingColor: Binding<Color> {
        Binding(
            get: { Color(hex: theme.incoming ?? "#eef2ff") },
            set: { theme.incoming = $0.hexString }
        )
    }
}

/// Список из 1–3 цветов с кнопками «добавить» и «убрать».
private struct ColorStops: View {
    @Binding var colors: [String]
    var label: String
    var maxCount = ChatTheme.maxStops

    var body: some View {
        ForEach(colors.indices, id: \.self) { index in
            HStack {
                ColorPicker(colors.count > 1 ? "\(label) \(index + 1)" : label, selection: binding(index), supportsOpacity: false)
                if colors.count > 1 {
                    Button("Убрать", systemImage: "minus.circle.fill") {
                        colors.remove(at: index)
                    }
                    .labelStyle(.iconOnly)
                    .foregroundStyle(.red)
                    .buttonStyle(.borderless)
                }
            }
        }
        if colors.count < maxCount {
            Button(colors.isEmpty ? L("Выбрать цвет") : L("Добавить цвет в градиент"), systemImage: "plus.circle") {
                colors.append(colors.last ?? "#667eea")
            }
        }
    }

    private func binding(_ index: Int) -> Binding<Color> {
        Binding(
            get: { colors.indices.contains(index) ? Color(hex: colors[index]) : .clear },
            set: { if colors.indices.contains(index) { colors[index] = $0.hexString } }
        )
    }
}
