import SwiftUI

/// Настройки в духе Telegram: шапка профиля и короткие группы строк
/// с контурными значками в цвет темы. Подробности — на вложенных экранах.
struct SettingsView: View {
    @Environment(AppModel.self) private var app
    @Environment(ThemeStore.self) private var themes
    @Environment(\.openURL) private var openURL
    @State private var editingProfile = false
    @State private var showingQR = false
    @State private var confirmLogout = false
    @State private var smartReplies = SmartReplyModel.isEnabled
    /// Открытое «Избранное» (id чата) — в стеке профиля, не в списке чатов.
    @State private var savedChatId: String?
    @State private var openingSaved = false

    var body: some View {
        NavigationStack {
            List {
                header
                photoSection
                AccountsSection()
                peopleSection
                preferencesSection
                helpSection
                accountSection
            }
            .listSectionSpacing(.compact)
            .navigationTitle("Профиль")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { toolbarItems }
            .task { await app.push.refreshAuthorization() }
            .navigationDestination(isPresented: $editingProfile) {
                EditProfileView()
            }
            .navigationDestination(item: $savedChatId) { chatId in
                ChatView(chatId: chatId, app: app)
            }
            .sheet(isPresented: $showingQR) {
                ProfileQRSheet(username: app.myUsername, link: profileLink)
                    .presentationDetents([.medium])
            }
            .confirmationDialog("Выйти из аккаунта?", isPresented: $confirmLogout, titleVisibility: .visible) {
                Button("Выйти", role: .destructive) { Task { await app.logout() } }
            } message: {
                if app.accounts.count > 1 {
                    Text("Откроется другой аккаунт на этом устройстве.")
                }
            }
        }
        .hidesTabBar(savedChatId != nil)
    }

    // MARK: Части экрана

    @ToolbarContentBuilder
    private var toolbarItems: some ToolbarContent {
        if !app.myUsername.isEmpty {
            ToolbarItem(placement: .topBarLeading) {
                Button("QR-код профиля", systemImage: "qrcode") { showingQR = true }
            }
        }
        ToolbarItem(placement: .topBarTrailing) {
            Button("Изменить") { editingProfile = true }
        }
    }

    private var header: some View {
        Section {
            SettingsHeader(
                username: app.myUsername,
                fullName: app.me?.fullName,
                phone: app.me?.phone,
                style: app.me?.style ?? .empty
            ) {
                editingProfile = true
            }
            .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 8, trailing: 16))
            .listRowBackground(Color.clear)
        }
    }

    /// Как «Set Profile Photo» в Telegram — только пока фото нет.
    @ViewBuilder
    private var photoSection: some View {
        if app.me?.style.avatar == nil {
            Section {
                Button { editingProfile = true } label: {
                    Label {
                        Text("Выбрать фотографию")
                    } icon: {
                        Image("settings-camera")
                            .renderingMode(.template)
                            .resizable()
                            .scaledToFit()
                            .frame(width: 22, height: 22)
                    }
                }
                .foregroundStyle(.tint)
            }
        }
    }

    private var peopleSection: some View {
        Section {
            Button(action: openSaved) {
                LabeledContent {
                    if openingSaved { ProgressView() }
                } label: {
                    SettingsLabel(title: "Избранное", icon: "bookmark")
                }
            }
            .foregroundStyle(.primary)
            .disabled(openingSaved)
            .accessibilityHint("Заметки и сохранённые сообщения")

            NavigationLink {
                ProfileView(username: app.myUsername)
            } label: {
                SettingsLabel(title: "Как меня видят", icon: "profile")
            }
            .disabled(app.myUsername.isEmpty)
        }
    }

    private var preferencesSection: some View {
        Section {
            Button(action: openNotificationSettings) {
                LabeledContent {
                    Text(notificationStatus)
                } label: {
                    SettingsLabel(title: "Уведомления", icon: "bell")
                }
            }
            .foregroundStyle(.primary)

            NavigationLink {
                BlockedUsersView()
            } label: {
                LabeledContent {
                    if !app.blocked.isEmpty { Text("\(app.blocked.count)") }
                } label: {
                    SettingsLabel(title: "Заблокированные", icon: "lock")
                }
            }

            NavigationLink {
                GroupInvitesView()
            } label: {
                LabeledContent {
                    Text((app.me?.groupInvites ?? .everyone).title)
                } label: {
                    SettingsLabel(title: "Приглашения в группы", icon: "profile")
                }
            }

            NavigationLink {
                DevicesView()
            } label: {
                SettingsLabel(title: "Устройства", icon: "devices")
            }

            NavigationLink {
                AppearanceView()
            } label: {
                LabeledContent {
                    Text(themes.current.name)
                } label: {
                    SettingsLabel(title: "Оформление", icon: "appearance")
                }
            }

            if SmartReplyModel.isSupported {
                Toggle(isOn: $smartReplies) {
                    SettingsLabel(title: "Быстрые ответы", icon: "sparkles")
                }
                .onChange(of: smartReplies) { _, value in SmartReplyModel.isEnabled = value }
                .accessibilityHint("Apple Intelligence предлагает ответы прямо на iPhone, переписка никуда не отправляется")
            }
        }
    }

    private var helpSection: some View {
        Section {
            Button {
                Task { await app.startChat(with: KilinAssistant.username) }
            } label: {
                LabeledContent {
                    Text("ИИ-ассистент")
                } label: {
                    SettingsLabel(title: "Спросить Kilin", icon: "kilin")
                }
            }
            NavigationLink {
                AboutView()
            } label: {
                LabeledContent {
                    Text(AppConfig.appVersion)
                } label: {
                    SettingsLabel(title: "О приложении", icon: "info")
                }
            }
        }
    }

    private var accountSection: some View {
        Section {
            Button { confirmLogout = true } label: {
                SettingsLabel(title: "Выйти", icon: "logout", destructive: true)
            }
            NavigationLink {
                DeleteAccountView()
            } label: {
                SettingsLabel(title: "Удалить аккаунт", icon: "trash", destructive: true)
            }
        }
    }

    // MARK: Действия

    /// «Избранное» открывается прямо здесь: в списке чатов его больше нет.
    /// id берём из списка; если список ещё не пришёл — сервер вернёт его на «чат с собой».
    private func openSaved() {
        if let saved = app.chatList.savedChat {
            savedChatId = saved.id
            return
        }
        guard !app.myUsername.isEmpty else { return }
        openingSaved = true
        Task {
            defer { openingSaved = false }
            do {
                let chatId = try await app.api.createDM(username: app.myUsername)
                await app.chatList.refresh()
                savedChatId = chatId
            } catch {
                app.notice = error.localizedDescription
            }
        }
    }

    // MARK: Данные

    private var profileLink: URL {
        AppConfig.serverURL.appending(path: "profile").appending(path: app.myUsername)
    }

    private var notificationStatus: String {
        switch app.push.authorization {
        case .authorized, .provisional, .ephemeral: "Вкл."
        case .denied: "Выкл."
        default: "Включить"
        }
    }

    /// Ещё не спрашивали — спрашиваем; иначе — в настройки iPhone,
    /// где уведомления включают и выключают.
    private func openNotificationSettings() {
        if app.push.authorization == .notDetermined {
            Task { await app.push.requestAuthorization() }
        } else if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
            openURL(url)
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
        .navigationBarTitleDisplayMode(.inline)
        .task { await app.loadBlocked() }
    }
}

/// Кто может добавлять вас в группы. По ссылке-приглашению вступить можно
/// всегда — это решает сам человек.
struct GroupInvitesView: View {
    @Environment(AppModel.self) private var app
    @State private var saving = false

    private var current: GroupInvitePolicy { app.me?.groupInvites ?? .everyone }

    var body: some View {
        List {
            Section {
                ForEach(GroupInvitePolicy.allCases) { policy in
                    Button {
                        select(policy)
                    } label: {
                        HStack {
                            Text(policy.title).foregroundStyle(.primary)
                            Spacer()
                            if policy == current {
                                Image(systemName: "checkmark")
                                    .fontWeight(.semibold)
                                    .foregroundStyle(.tint)
                            }
                        }
                        .contentShape(.rect)
                    }
                    .disabled(saving)
                    .accessibilityAddTraits(policy == current ? .isSelected : [])
                }
            } header: {
                Text("Кто может добавлять меня в группы")
            } footer: {
                Text("Заблокированные вами не смогут добавить вас в группу никогда. По ссылке-приглашению вы всегда можете вступить сами.")
            }
        }
        .navigationTitle("Приглашения в группы")
        .navigationBarTitleDisplayMode(.inline)
        .sensoryFeedback(.selection, trigger: current)
    }

    private func select(_ policy: GroupInvitePolicy) {
        guard policy != current, !saving else { return }
        let previous = current
        app.me?.groupInvites = policy
        saving = true
        Task {
            defer { saving = false }
            do {
                try await app.api.setGroupInvites(policy)
            } catch {
                app.me?.groupInvites = previous
                app.notice = error.localizedDescription
            }
        }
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
        .navigationBarTitleDisplayMode(.inline)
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
