import SwiftUI

/// Правила публичного имени канала — те же, что проверяет сервер:
/// латиница, цифры и «_», от 5 до 32 символов, первая — буква.
enum ChannelName {
    static func isValid(_ name: String) -> Bool {
        let chars = Array(name)
        guard (5...32).contains(chars.count), let first = chars.first, first.isASCII, first.isLetter else { return false }
        return chars.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_") }
    }

    static let hint = L("От 5 до 32 символов: латиница, цифры и «_», первая — буква")

    /// Проверка имени по мере ввода: на сервере — только если оно похоже на правильное.
    /// `chatId` — свой канал: его собственное имя не считается занятым.
    @MainActor
    static func check(_ raw: String, chatId: String? = nil, api: APIClient) async -> UsernameStatus? {
        let name = raw.trimmingCharacters(in: .whitespaces)
        guard !name.isEmpty else { return .idle }
        guard isValid(name) else { return .taken(hint) }
        do {
            let result = try await api.channelUsernameAvailable(name, chatId: chatId)
            return result.available ? .available : .taken(result.reason ?? L("Это имя занято"))
        } catch is CancellationError {
            return nil
        } catch {
            return .idle
        }
    }
}

/// Создание канала: название, описание, аватар, публичный или частный.
struct NewChannelView: View {
    var onCreated: (String) -> Void

    @Environment(AppModel.self) private var app
    @State private var title = ""
    @State private var about = ""
    @State private var isPublic = false
    @State private var username = ""
    @State private var status: UsernameStatus = .idle
    @State private var style = AvatarStyle.empty
    @State private var editingAvatar = false
    @State private var busy = false
    @State private var error: String?

    private var cleanTitle: String { title.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var canCreate: Bool { !busy && !cleanTitle.isEmpty && (!isPublic || status == .available) }

    var body: some View {
        List {
            Section {
                HStack(spacing: 14) {
                    Button {
                        editingAvatar = true
                    } label: {
                        AvatarView(name: cleanTitle.isEmpty ? L("Канал") : cleanTitle, style: style, size: 64)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Выбрать аватар канала")
                    TextField("Название канала", text: $title)
                        .onChange(of: title) { _, new in
                            if new.count > Palette.maxChannelTitle { title = String(new.prefix(Palette.maxChannelTitle)) }
                        }
                }
                TextField("Описание (необязательно)", text: $about, axis: .vertical)
                    .lineLimit(1...4)
                    .onChange(of: about) { _, new in
                        if new.count > Palette.maxChannelDescription { about = String(new.prefix(Palette.maxChannelDescription)) }
                    }
            }

            Section {
                Toggle("Публичный канал", isOn: $isPublic.animation())
            } footer: {
                Text(isPublic
                    ? L("Публичный канал находят через поиск и открывают по ссылке.")
                    : L("В частный канал попадают только по ссылке-приглашению."))
            }

            if isPublic {
                Section {
                    HStack {
                        Text("@").foregroundStyle(.secondary)
                        TextField("имя_канала", text: $username)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        UsernameStatusIcon(status: status)
                    }
                } header: {
                    Text("Имя канала")
                } footer: {
                    nameFooter
                }
            }

            if let error {
                Section { Text(error).foregroundStyle(.red) }
            }
        }
        .navigationTitle("Новый канал")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Создать") { Task { await create() } }
                    .disabled(!canCreate)
            }
        }
        .sheet(isPresented: $editingAvatar) {
            AvatarEditorView(name: cleanTitle.isEmpty ? L("Канал") : cleanTitle, initial: style) { style = $0 }
        }
        .task(id: isPublic ? username : "") { await checkName() }
    }

    @ViewBuilder
    private var nameFooter: some View {
        switch status {
        case .taken(let reason):
            Text(reason)
        case .available:
            Text(L("Ссылка на канал: %@", "\(ChannelLink.url(username.trimmingCharacters(in: .whitespaces)).absoluteString)"))
        default:
            Text(ChannelName.hint)
        }
    }

    private func checkName() async {
        guard isPublic else {
            status = .idle
            return
        }
        let name = username.trimmingCharacters(in: .whitespaces)
        if ChannelName.isValid(name) {
            status = .checking
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
        }
        if let next = await ChannelName.check(name, api: app.api), !Task.isCancelled { status = next }
    }

    private func create() async {
        busy = true
        defer { busy = false }
        do {
            let name = isPublic ? username.trimmingCharacters(in: .whitespaces) : nil
            let id = try await app.api.createChannel(
                title: cleanTitle,
                description: about.trimmingCharacters(in: .whitespacesAndNewlines),
                username: name,
                style: style
            )
            await app.chatList.refresh()
            onCreated(id)
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// Поиск публичных каналов.
struct ChannelDirectoryView: View {
    var onOpen: (ChannelCard) -> Void

    @Environment(AppModel.self) private var app
    @State private var query = ""
    @State private var results: [ChannelCard] = []
    @State private var searching = false
    @State private var error: String?

    private var trimmed: String { query.trimmingCharacters(in: .whitespaces) }

    var body: some View {
        List {
            if trimmed.count < 2 {
                ContentUnavailableView(
                    L("Поиск каналов"),
                    systemImage: "megaphone",
                    description: Text("Введите название или @имя канала.")
                )
                .listRowBackground(Color.clear)
            } else if searching && results.isEmpty {
                ProgressView().frame(maxWidth: .infinity)
            } else if results.isEmpty {
                Text(error ?? L("Ничего не нашли")).foregroundStyle(.secondary)
            }
            ForEach(results) { card in
                Button {
                    onOpen(card)
                } label: {
                    ChannelCardRow(card: card)
                }
                .buttonStyle(.plain)
            }
        }
        .navigationTitle("Каналы")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: L("Название или @имя"))
        .textInputAutocapitalization(.never)
        .task(id: query) { await search() }
    }

    private func search() async {
        guard trimmed.count >= 2 else {
            results = []
            searching = false
            return
        }
        searching = true
        try? await Task.sleep(for: .milliseconds(300))
        guard !Task.isCancelled else { return }
        do {
            let found = try await app.api.searchChannels(trimmed)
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

/// Строка канала в поиске: аватар, название, @имя и подписчики, описание.
struct ChannelCardRow: View {
    var card: ChannelCard

    var body: some View {
        HStack(spacing: 12) {
            AvatarView(name: card.title, style: card.style, size: 46)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Text(card.title).font(.body.weight(.medium)).lineLimit(1)
                    if card.isMember {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.caption)
                            .foregroundStyle(.tint)
                            .accessibilityLabel("Вы подписаны")
                    }
                }
                Text("@\(card.username) · \(Formatters.subscribers(card.subscribers))")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                if !card.description.isEmpty {
                    Text(card.description)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }
}
