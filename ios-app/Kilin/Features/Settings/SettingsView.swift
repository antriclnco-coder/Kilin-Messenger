import SwiftUI

struct SettingsView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL
    @State private var editingAvatar = false
    @State private var confirmLogout = false
    @State private var smartReplies = SmartReplyModel.isEnabled

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 16) {
                        Button {
                            editingAvatar = true
                        } label: {
                            AvatarView(name: app.myUsername, style: app.me?.style ?? .empty, size: 72)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Изменить аватар")

                        VStack(alignment: .leading, spacing: 4) {
                            Text(app.myUsername.isEmpty ? "Kilin" : app.myUsername)
                                .font(.title3.weight(.bold))
                            Text("@\(app.myUsername)")
                                .foregroundStyle(.secondary)
                        }
                    }
                    .padding(.vertical, 6)

                    NavigationLink {
                        EditProfileView()
                    } label: {
                        Label("О себе", systemImage: "text.quote")
                    }
                }

                Section("Уведомления") {
                    LabeledContent {
                        Text(notificationStatus).foregroundStyle(.secondary)
                    } label: {
                        Label("Push-уведомления", systemImage: "bell.badge")
                    }
                    if app.push.authorization == .denied {
                        Button("Открыть настройки iPhone") {
                            if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
                        }
                    } else if app.push.authorization == .notDetermined {
                        Button("Включить уведомления") { Task { await app.push.requestAuthorization() } }
                    }
                }

                if SmartReplyModel.isSupported {
                    Section {
                        Toggle(isOn: $smartReplies) {
                            Label("Быстрые ответы", systemImage: "sparkles")
                        }
                        .onChange(of: smartReplies) { _, value in SmartReplyModel.isEnabled = value }
                    } footer: {
                        Text("Apple Intelligence предлагает варианты ответа прямо на iPhone. Переписка никуда не отправляется.")
                    }
                }

                Section("Конфиденциальность") {
                    NavigationLink {
                        BlockedUsersView()
                    } label: {
                        LabeledContent {
                            Text("\(app.blocked.count)").foregroundStyle(.secondary)
                        } label: {
                            Label("Заблокированные", systemImage: "hand.raised")
                        }
                    }
                }

                Section("Помощь") {
                    Button {
                        Task { await app.startChat(with: SupportAccount.username) }
                    } label: {
                        Label("Написать в поддержку", systemImage: "questionmark.bubble")
                    }
                    LabeledContent("Сервер", value: AppConfig.serverURL.host() ?? AppConfig.serverURL.absoluteString)
                    LabeledContent("Версия", value: AppConfig.appVersion)
                }

                Section {
                    Button("Выйти", systemImage: "rectangle.portrait.and.arrow.right") {
                        confirmLogout = true
                    }
                    NavigationLink {
                        DeleteAccountView()
                    } label: {
                        Label("Удалить аккаунт", systemImage: "person.crop.circle.badge.xmark")
                            .foregroundStyle(.red)
                    }
                }
            }
            .navigationTitle("Настройки")
            .task { await app.push.refreshAuthorization() }
            .sheet(isPresented: $editingAvatar) {
                AvatarEditorView(name: app.myUsername, initial: app.me?.style ?? .empty) { style in
                    Task {
                        do {
                            try await app.api.updateProfile(style: style)
                            await app.reloadProfile()
                        } catch {
                            app.notice = error.localizedDescription
                        }
                    }
                }
            }
            .confirmationDialog("Выйти из аккаунта?", isPresented: $confirmLogout, titleVisibility: .visible) {
                Button("Выйти", role: .destructive) { Task { await app.logout() } }
            }
        }
    }

    private var notificationStatus: String {
        switch app.push.authorization {
        case .authorized, .provisional, .ephemeral: "включены"
        case .denied: "выключены"
        default: "не настроены"
        }
    }
}

struct EditProfileView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var bio = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Form {
            Section {
                TextField("Пара слов о себе", text: $bio, axis: .vertical)
                    .lineLimit(3...8)
                    .onChange(of: bio) { _, new in
                        if new.count > Palette.maxBioLength { bio = String(new.prefix(Palette.maxBioLength)) }
                    }
            } footer: {
                Text(error ?? "\(bio.count)/\(Palette.maxBioLength)")
                    .foregroundStyle(error == nil ? Color.secondary : Color.red)
            }
        }
        .navigationTitle("О себе")
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Сохранить") { Task { await save() } }
                    .disabled(busy)
            }
        }
        .onAppear { bio = app.me?.bio ?? "" }
    }

    private func save() async {
        busy = true
        defer { busy = false }
        do {
            try await app.api.updateProfile(bio: bio)
            await app.reloadProfile()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct BlockedUsersView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        List {
            if app.blocked.isEmpty {
                ContentUnavailableView(
                    "Никого нет",
                    systemImage: "hand.raised",
                    description: Text("Заблокировать можно из профиля пользователя.")
                )
                .listRowBackground(Color.clear)
            }
            ForEach(app.blocked.sorted(), id: \.self) { username in
                HStack {
                    Text("@\(username)")
                    Spacer()
                    Button("Разблокировать") {
                        Task { await app.setBlocked(username, false) }
                    }
                    .buttonStyle(.glass)
                }
            }
        }
        .navigationTitle("Заблокированные")
        .task { await app.loadBlocked() }
    }
}

/// Удаление аккаунта прямо в приложении (App Store 5.1.1(v)).
struct DeleteAccountView: View {
    @Environment(AppModel.self) private var app
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?
    @State private var confirm = false

    var body: some View {
        Form {
            Section {
                Label("Будут удалены профиль, личные чаты и ваши сообщения. Из групп вы выйдете. Восстановить аккаунт нельзя.", systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.red)
            }
            Section("Подтвердите паролем") {
                SecureField("Пароль", text: $password)
                    .textContentType(.password)
            }
            if let error {
                Section { Text(error).foregroundStyle(.red) }
            }
            Section {
                Button("Удалить аккаунт навсегда", role: .destructive) { confirm = true }
                    .disabled(password.isEmpty || busy)
            }
        }
        .navigationTitle("Удаление аккаунта")
        .confirmationDialog("Удалить аккаунт навсегда?", isPresented: $confirm, titleVisibility: .visible) {
            Button("Удалить", role: .destructive) { Task { await delete() } }
        }
    }

    private func delete() async {
        busy = true
        defer { busy = false }
        do {
            await app.push.unregister()
            try await app.api.deleteAccount(password: password)
            app.accountDeleted()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
