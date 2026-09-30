import SwiftUI

/// Новый чат: контакты, поиск людей по имени или логину, создание группы.
struct NewChatView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    @State private var query = ""
    @State private var results: [UserSearchResult] = []
    @State private var searching = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    NavigationLink {
                        CreateGroupView { chatId in
                            dismiss()
                            app.openChat(chatId)
                        }
                    } label: {
                        Label("Создать группу", systemImage: "person.3")
                    }
                    NavigationLink {
                        NewChannelView { chatId in
                            dismiss()
                            app.openChat(chatId)
                        }
                    } label: {
                        Label("Создать канал", systemImage: "megaphone")
                    }
                    NavigationLink {
                        ChannelDirectoryView { card in
                            dismiss()
                            app.presentChannel(card)
                        }
                    } label: {
                        Label("Найти каналы", systemImage: "magnifyingglass")
                    }
                }

                if query.count < 2 && !app.contacts.contacts.isEmpty {
                    Section("Контакты") {
                        ForEach(app.contacts.contacts) { contact in
                            Button {
                                dismiss()
                                Task { await app.startChat(with: contact.username) }
                            } label: {
                                ContactRow(contact: contact)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }

                if query.count >= 2 {
                    Section("Люди") {
                        if searching && results.isEmpty {
                            ProgressView()
                        } else if results.isEmpty {
                            Text(error ?? L("Никого не нашли"))
                                .foregroundStyle(.secondary)
                        }
                        ForEach(results) { user in
                            Button {
                                dismiss()
                                Task { await app.startChat(with: user.username) }
                            } label: {
                                UserRow(user: user)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            .navigationTitle("Новый чат")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: L("Имя или логин"))
            .textInputAutocapitalization(.never)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Закрыть", systemImage: "xmark") { dismiss() }
                }
            }
            .task(id: query) { await search() }
            .task { await app.contacts.load() }
        }
    }

    private func search() async {
        let text = query.trimmingCharacters(in: .whitespaces)
        guard text.count >= 2 else {
            results = []
            searching = false
            return
        }
        searching = true
        try? await Task.sleep(for: .milliseconds(300))
        // Отменённый поиск ничего не трогает: индикатором и результатами
        // уже распоряжается поиск по новому запросу.
        guard !Task.isCancelled else { return }
        do {
            let found = try await app.api.searchUsers(text)
            guard !Task.isCancelled else { return }
            results = found
            error = nil
        } catch is CancellationError {
            return
        } catch {
            guard !Task.isCancelled else { return }
            self.error = error.localizedDescription
        }
        searching = false
    }
}

struct UserRow: View {
    var user: UserSearchResult
    var selected: Bool? = nil

    var body: some View {
        HStack(spacing: 12) {
            AvatarView(name: user.displayName, style: user.style, size: 42, online: user.online && !KilinAssistant.isKilin(user.username), assistant: KilinAssistant.isKilin(user.username))
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Text(user.displayName).font(.body.weight(.medium))
                    if user.username == KilinAssistant.username { VerifiedBadge() }
                }
                Text(KilinAssistant.isKilin(user.username) ? L("ИИ-ассистент") : "@\(user.username)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if let selected {
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(.title3)
                    .foregroundStyle(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
            }
        }
        .contentShape(Rectangle())
    }
}

struct CreateGroupView: View {
    var onCreated: (String) -> Void
    /// Для добавления в существующую группу — только выбор людей.
    var existingMembers: Set<String> = []
    var addMode = false

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss

    @State private var title = ""
    @State private var query = ""
    @State private var results: [UserSearchResult] = []
    @State private var selected: [UserSearchResult] = []
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        List {
            if !addMode {
                Section {
                    TextField("Название группы", text: $title)
                        .onChange(of: title) { _, new in
                            if new.count > Palette.maxGroupTitle { title = String(new.prefix(Palette.maxGroupTitle)) }
                        }
                } footer: {
                    Text("До 50 участников. Название можно поменять потом.")
                }
            }

            if !selected.isEmpty {
                Section(L("Выбрано: %@", "\(selected.count)")) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 12) {
                            ForEach(selected) { user in
                                Button {
                                    selected.removeAll { $0.username == user.username }
                                } label: {
                                    VStack(spacing: 4) {
                                        AvatarView(name: user.displayName, style: user.style, size: 44, assistant: KilinAssistant.isKilin(user.username))
                                        Text(user.displayName).font(.caption2).lineLimit(1)
                                    }
                                    .frame(width: 60)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }

            Section("Участники") {
                TextField("Найти по имени", text: $query)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                ForEach(results.filter { !existingMembers.contains($0.username) }) { user in
                    let isSelected = selected.contains { $0.username == user.username }
                    Button {
                        if isSelected {
                            selected.removeAll { $0.username == user.username }
                        } else {
                            selected.append(user)
                        }
                    } label: {
                        UserRow(user: user, selected: isSelected)
                    }
                    .buttonStyle(.plain)
                }
            }

            if let error {
                Section { Text(error).foregroundStyle(.red) }
            }
        }
        .navigationTitle(addMode ? L("Добавить участников") : L("Новая группа"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(addMode ? L("Добавить") : L("Создать")) { Task { await submit() } }
                    .disabled(busy || (addMode ? selected.isEmpty : title.trimmingCharacters(in: .whitespaces).isEmpty))
            }
        }
        .task(id: query) {
            let text = query.trimmingCharacters(in: .whitespaces)
            guard text.count >= 2 else { results = []; return }
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            results = (try? await app.api.searchUsers(text)) ?? []
        }
    }

    private func submit() async {
        busy = true
        defer { busy = false }
        if addMode {
            onCreated(selected.map(\.username).joined(separator: ","))
            dismiss()
            return
        }
        do {
            let created = try await app.api.createGroupReporting(title: title.trimmingCharacters(in: .whitespaces), members: selected.map(\.username))
            await app.chatList.refresh()
            // Кто-то запретил приглашать себя в группы — группа создана без него.
            if let notice = created.notice { app.notice = notice }
            onCreated(created.chatId)
        } catch {
            self.error = error.localizedDescription
        }
    }
}
