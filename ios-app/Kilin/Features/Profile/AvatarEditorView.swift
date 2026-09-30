import SwiftUI
import PhotosUI

/// Редактор аватарки: фото, эмодзи, цвет или градиент фона.
struct AvatarEditorView: View {
    var name: String
    var initial: AvatarStyle
    var onSave: (AvatarStyle) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var style: AvatarStyle = .empty
    @State private var mode: Mode = .emoji
    @State private var photoItem: PhotosPickerItem?
    @State private var processing = false
    @State private var error: String?

    enum Mode: String, CaseIterable, Identifiable {
        case photo = "Фото"
        case emoji = "Эмодзи"
        case color = "Фон"
        var id: String { rawValue }

        var title: String {
            switch self {
            case .photo: L("Фото")
            case .emoji: L("Эмодзи")
            case .color: L("Фон")
            }
        }
    }

    private let columns = [GridItem(.adaptive(minimum: 52), spacing: 12)]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 24) {
                    AvatarView(name: name, style: style, size: 128)
                        .overlay {
                            if processing { ProgressView().controlSize(.large) }
                        }
                        .padding(.top, 12)
                        .animation(.bouncy, value: style)

                    Picker("Тип", selection: $mode) {
                        ForEach(Mode.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)

                    switch mode {
                    case .photo: photoSection
                    case .emoji: emojiSection
                    case .color: colorSection
                    }

                    if let error {
                        Text(error).font(.footnote).foregroundStyle(.red)
                    }

                    Button("Сбросить", role: .destructive) {
                        style = .empty
                    }
                    .buttonStyle(.glass)
                }
                .padding(20)
            }
            .navigationTitle("Аватар")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена", systemImage: "xmark") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Готово", systemImage: "checkmark") {
                        onSave(style)
                        dismiss()
                    }
                    .disabled(processing)
                }
            }
            .onAppear {
                style = initial
                mode = initial.avatar != nil ? .photo : .emoji
            }
            .onChange(of: photoItem) { _, item in
                guard let item else { return }
                Task { await loadPhoto(item) }
            }
        }
    }

    private var photoSection: some View {
        VStack(spacing: 12) {
            PhotosPicker(selection: $photoItem, matching: .images) {
                Label(style.avatar == nil ? L("Выбрать фото") : L("Другое фото"), systemImage: "photo")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.glassProminent)
            .controlSize(.large)
            if style.avatar != nil {
                Button("Убрать фото", systemImage: "trash") { style.avatar = nil }
                    .buttonStyle(.glass)
            }
        }
    }

    private var emojiSection: some View {
        LazyVGrid(columns: columns, spacing: 12) {
            ForEach(Palette.emoji, id: \.self) { emoji in
                let selected = style.emoji == emoji && style.avatar == nil
                Button {
                    style.avatar = nil
                    style.emoji = selected ? nil : emoji
                } label: {
                    Text(emoji)
                        .font(.system(size: 30))
                        .frame(width: 52, height: 52)
                }
                .buttonStyle(.plain)
                .background(selected ? AnyShapeStyle(TintShapeStyle.tint.opacity(0.2)) : AnyShapeStyle(Color(.tertiarySystemFill)), in: .circle)
                .overlay(Circle().stroke(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(Color.clear), lineWidth: 2))
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
    }

    private var colorSection: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Градиенты").font(.headline)
            LazyVGrid(columns: columns, spacing: 12) {
                ForEach(Palette.gradients.indices, id: \.self) { index in
                    swatch(selected: style.gradient == index) {
                        if let gradient = Palette.gradient(index) { Circle().fill(gradient) }
                    } action: {
                        style.gradient = index
                        style.color = nil
                    }
                }
            }
            Text("Цвета").font(.headline)
            LazyVGrid(columns: columns, spacing: 12) {
                ForEach(Palette.colors, id: \.self) { hex in
                    swatch(selected: style.color == hex && style.gradient == nil) {
                        Circle().fill(Color(hex: hex))
                    } action: {
                        style.color = hex
                        style.gradient = nil
                    }
                }
            }
        }
    }

    private func swatch<Fill: View>(selected: Bool, @ViewBuilder fill: () -> Fill, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            fill()
                .frame(width: 48, height: 48)
                .overlay {
                    if selected {
                        Image(systemName: "checkmark")
                            .font(.headline)
                            .foregroundStyle(.white)
                    }
                }
                .padding(2)
                .overlay(Circle().stroke(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(Color.clear), lineWidth: 2))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func loadPhoto(_ item: PhotosPickerItem) async {
        processing = true
        defer { processing = false }
        guard let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) else {
            error = L("Не удалось открыть фото")
            return
        }
        if let dataURL = await MediaEncoder.avatar(image) {
            style.avatar = dataURL
            error = nil
        } else {
            error = L("Фото слишком большое")
        }
    }
}
