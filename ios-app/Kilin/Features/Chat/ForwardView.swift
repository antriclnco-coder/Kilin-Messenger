import SwiftUI

/// Выбор чата для пересылки.
struct ForwardView: View {
    var message: Message
    var store: ChatStore

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var sending: String?
    @State private var error: String?

    private var chats: [ChatSummary] {
        let text = query.lowercased()
        return app.chatList.chats.filter {
            // В канал пересылают только админы с правом публикации.
            !$0.isSystem && $0.canPost && (text.isEmpty || $0.displayName.lowercased().contains(text))
        }
    }

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Text(error).foregroundStyle(.red)
                }
                ForEach(chats) { chat in
                    Button {
                        Task { await forward(to: chat) }
                    } label: {
                        HStack(spacing: 12) {
                            ChatAvatar(chat: chat, size: 40)
                            Text(chat.isSaved ? L("Избранное") : chat.displayName)
                            Spacer()
                            if sending == chat.id { ProgressView() }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(sending != nil)
                }
            }
            .navigationTitle("Переслать")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: L("Кому"))
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена", systemImage: "xmark") { dismiss() }
                }
            }
        }
    }

    private func forward(to chat: ChatSummary) async {
        sending = chat.id
        defer { sending = nil }
        do {
            try await store.forward(message, to: chat.id)
            app.notice = chat.isSaved ? L("Сохранено в Избранное") : L("Переслано: %@", "\(chat.displayName)")
            await app.chatList.refresh()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// Жалоба на сообщение или пользователя (App Store 1.2).
struct ReportView: View {
    var chatId: String?
    var messageId: String?
    var username: String?

    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var reason = Reason.spam
    @State private var details = ""
    @State private var busy = false
    @State private var error: String?
    @State private var alsoBlock = false

    enum Reason: String, CaseIterable, Identifiable {
        case spam = "Спам"
        case abuse = "Оскорбления или травля"
        case fraud = "Мошенничество"
        case violence = "Насилие или угрозы"
        case adult = "Непристойный контент"
        case other = "Другое"
        var id: String { rawValue }

        /// Название для человека; в жалобу уходит `rawValue` — модераторы читают её по-русски.
        var title: String {
            switch self {
            case .spam: L("Спам")
            case .abuse: L("Оскорбления или травля")
            case .fraud: L("Мошенничество")
            case .violence: L("Насилие или угрозы")
            case .adult: L("Непристойный контент")
            case .other: L("Другое")
            }
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Причина") {
                    Picker("Причина", selection: $reason) {
                        ForEach(Reason.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                }
                Section {
                    TextField("Подробности (необязательно)", text: $details, axis: .vertical)
                        .lineLimit(2...5)
                    if let username, username != KilinAssistant.username {
                        Toggle(L("Заблокировать @%@", "\(username)"), isOn: $alsoBlock)
                    }
                } footer: {
                    Text(error ?? L("Модераторы Kilin рассмотрят жалобу в течение суток."))
                        .foregroundStyle(error == nil ? Color.secondary : Color.red)
                }
            }
            .navigationTitle("Пожаловаться")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Отмена", systemImage: "xmark") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Отправить") { Task { await send() } }
                        .disabled(busy)
                }
            }
        }
    }

    private func send() async {
        busy = true
        defer { busy = false }
        let text = details.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            try await app.api.report(
                chatId: chatId,
                messageId: messageId,
                username: username,
                reason: text.isEmpty ? reason.rawValue : "\(reason.rawValue): \(text)"
            )
            if alsoBlock, let username { await app.setBlocked(username, true) }
            app.notice = L("Жалоба отправлена. Спасибо!")
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
