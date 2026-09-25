import SwiftUI

/// Папки чатов: список, создание, название, значок и состав. Сохраняется на
/// сервере целиком — те же папки видны в веб-версии.
struct FolderEditorView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var draft: [ChatFolder] = []
    @State private var loaded = false
    @State private var saving = false
    @State private var failure: String?

    static let emoji = ["💼", "🏠", "❤️", "⭐", "🎓", "🎮", "✈️", "🛒", "📌", "🔥"]

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach($draft) { $folder in
                        NavigationLink {
                            FolderDetailView(folder: $folder, chats: app.chatList.chats)
                        } label: {
                            HStack(spacing: 12) {
                                Text(folder.emoji ?? "📁")
                                    .frame(width: 30, height: 30)
                                    .background(Color.primary.opacity(0.07), in: .circle)
                                Text(folder.name.isEmpty ? "Без названия" : folder.name)
                                    .foregroundStyle(folder.name.isEmpty ? .secondary : .primary)
                                Spacer()
                                Text("\(folder.chatIds.count)")
                                    .foregroundStyle(.secondary)
                                    .monospacedDigit()
                            }
                        }
                    }
                    .onDelete { draft.remove(atOffsets: $0) }
                    .onMove { draft.move(fromOffsets: $0, toOffset: $1) }

                    if draft.count < 10 {
                        Button("Новая папка", systemImage: "folder.badge.plus") {
                            draft.append(ChatFolder(
                                id: "f" + UUID().uuidString.prefix(8).lowercased(),
                                name: "",
                                emoji: Self.emoji[draft.count % Self.emoji.count],
                                chatIds: []
                            ))
                        }
                    }
                } footer: {
                    Text("Разложите чаты по папкам — «Работа», «Семья», «Учёба». Папки появятся над списком чатов и в веб-версии.")
                }

                if let failure {
                    Section { Text(failure).foregroundStyle(.red) }
                }
            }
            .navigationTitle("Папки")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена", role: .cancel) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Сохранить") { Task { await save() } }
                        .disabled(saving)
                }
                ToolbarItem(placement: .topBarLeading) {
                    EditButton()
                }
            }
            .onAppear {
                guard !loaded else { return }
                loaded = true
                draft = app.chatList.folders
            }
        }
    }

    private func save() async {
        guard !draft.contains(where: { $0.name.trimmingCharacters(in: .whitespaces).isEmpty }) else {
            failure = "У каждой папки должно быть название"
            return
        }
        saving = true
        defer { saving = false }
        do {
            try await app.chatList.saveFolders(draft.map {
                var folder = $0
                folder.name = folder.name.trimmingCharacters(in: .whitespaces)
                return folder
            })
            dismiss()
        } catch {
            failure = error.localizedDescription
        }
    }
}

/// Одна папка: название, значок и чаты в ней.
private struct FolderDetailView: View {
    @Binding var folder: ChatFolder
    var chats: [ChatSummary]

    var body: some View {
        List {
            Section("Название") {
                TextField("Например, «Работа»", text: $folder.name)
                    .onChange(of: folder.name) { _, value in
                        if value.count > 24 { folder.name = String(value.prefix(24)) }
                    }
            }
            Section("Значок") {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(FolderEditorView.emoji, id: \.self) { emoji in
                            Button {
                                folder.emoji = emoji
                            } label: {
                                Text(emoji)
                                    .font(.title3)
                                    .frame(width: 40, height: 40)
                                    .background(
                                        folder.emoji == emoji ? AnyShapeStyle(TintShapeStyle.tint.opacity(0.2)) : AnyShapeStyle(Color.clear),
                                        in: .circle
                                    )
                                    .overlay(Circle().stroke(folder.emoji == emoji ? AnyShapeStyle(.tint) : AnyShapeStyle(Color.clear), lineWidth: 2))
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(folder.emoji == emoji ? .isSelected : [])
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
            Section("Чаты в папке") {
                ForEach(chats) { chat in
                    let included = folder.chatIds.contains(chat.id)
                    Button {
                        if included {
                            folder.chatIds.removeAll { $0 == chat.id }
                        } else {
                            folder.chatIds.append(chat.id)
                        }
                    } label: {
                        HStack(spacing: 12) {
                            ChatAvatar(chat: chat, size: 34)
                            Text(chat.displayName).foregroundStyle(.primary)
                            Spacer()
                            Image(systemName: included ? "checkmark.circle.fill" : "circle")
                                .font(.title3)
                                .foregroundStyle(included ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
                        }
                    }
                    .accessibilityAddTraits(included ? .isSelected : [])
                }
            }
        }
        .navigationTitle(folder.name.isEmpty ? "Папка" : folder.name)
        .navigationBarTitleDisplayMode(.inline)
    }
}
