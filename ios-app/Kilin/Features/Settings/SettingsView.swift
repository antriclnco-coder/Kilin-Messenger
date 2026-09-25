import SwiftUI

struct SettingsView: View {
    @Environment(AppModel.self) private var app
    @Environment(ThemeStore.self) private var themes
    @Environment(\.openURL) private var openURL
    @State private var editingProfile = false
    @State private var confirmLogout = false
    @State private var smartReplies = SmartReplyModel.isEnabled

    var body: some View {
        @Bindable var themes = themes

        NavigationStack {
            List {
                Section {
                    ProfileHeader(
                        name: app.myUsername,
                        fullName: app.me?.fullName,
                        phone: app.me?.phone,
                        style: app.me?.style ?? .empty,
                        bio: app.me?.bio ?? ""
                    ) {
                        editingProfile = true
                    }
                    .listRowInsets(EdgeInsets(top: 20, leading: 16, bottom: 20, trailing: 16))
                    .listRowBackground(Color.clear)
                }

                Section {
                    NavigationLink {
                        ContactsView()
                    } label: {
                        Label("Контакты", systemImage: "person.crop.circle")
                    }
                }

                Section("Оформление") {
                    Picker(selection: $themes.appearance) {
                        ForEach(AppearanceMode.allCases) { mode in
                            Label(mode.title, systemImage: mode.symbol).tag(mode)
                        }
                    } label: {
                        Label("Тема", systemImage: "circle.lefthalf.filled")
                    }
                    .pickerStyle(.menu)
                    NavigationLink {
                        AppearanceView()
                    } label: {
                        LabeledContent {
                            Text(themes.current.name).foregroundStyle(.secondary)
                        } label: {
                            Label("Темы и цвета чата", systemImage: "paintpalette")
                        }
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
            .navigationDestination(isPresented: $editingProfile) {
                EditProfileView()
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Изменить") { editingProfile = true }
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

/// Карточка профиля вверху настроек: аватар, имя, «о себе»
/// и заметная кнопка редактирования.
private struct ProfileHeader: View {
    var name: String
    var fullName: String?
    var phone: String?
    var style: AvatarStyle
    var bio: String
    var onEdit: () -> Void

    var body: some View {
        VStack(spacing: 14) {
            Button(action: onEdit) {
                AvatarView(name: fullName ?? name, style: style, size: 96)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Изменить профиль")

            VStack(spacing: 4) {
                Text(fullName ?? (name.isEmpty ? "Kilin" : "@\(name)"))
                    .font(.title2.weight(.bold))
                if fullName != nil || phone != nil {
                    Text([fullName == nil || name.isEmpty ? nil : "@\(name)", phone.map(PhoneCountry.display)]
                        .compactMap { $0 }
                        .joined(separator: " · "))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
                Text(bio.isEmpty ? "Расскажите о себе — это увидят собеседники" : bio)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .lineLimit(3)
            }

            Button(action: onEdit) {
                Label("Редактировать профиль", systemImage: "pencil")
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 6)
            }
            .buttonStyle(.glass)
        }
        .frame(maxWidth: .infinity)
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
            // Аккаунт остался (например, неверный пароль) — токены push
            // уже сняты, регистрируем их обратно, иначе уведомления пропадут.
            await app.push.registerIfAllowed()
            self.error = error.localizedDescription
        }
    }
}
