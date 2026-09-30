import SwiftUI

struct RootView: View {
    @Environment(AppModel.self) private var app
    @Environment(ThemeStore.self) private var themes
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var onboarding

    var body: some View {
        @Bindable var app = app
        @Bindable var calls = app.calls

        ZStack {
            // Один фон на все экраны входа: при смене шага он не мигает,
            // а перетекает (см. KilinBackdrop).
            if isOnboarding {
                KilinBackdrop(step: onboardingStep ?? 0)
                    .transition(.opacity)
            }

            Group {
                switch app.phase {
                case .launching:
                    SplashView()
                case .signedOut:
                    AuthView()
                case .needsUsername:
                    IdentityView()
                case .signedIn:
                    if app.needsProfileSetup {
                        ProfileSetupView()
                    } else {
                        MainTabView()
                    }
                }
            }
            .transition(.onboardingStep(reduceMotion: reduceMotion))
        }
        .environment(\.onboardingNamespace, onboarding)
        .animation(stepAnimation, value: app.phase)
        .animation(stepAnimation, value: app.needsProfileSetup)
        .overlay(alignment: .top) {
            if let step = onboardingStep {
                OnboardingProgress(step: step)
                    .padding(.top, 6)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(stepAnimation, value: onboardingStep)
        .fullScreenCover(isPresented: $calls.isScreenPresented) {
            CallScreen()
                .environment(app)
        }
        .sheet(item: $app.invite) { invite in
            InviteSheet(invite: invite)
                .environment(app)
                .presentationDetents([.medium])
        }
        .sheet(item: $app.channelCard) { card in
            ChannelPreviewSheet(card: card)
                .environment(app)
                .presentationDetents([.medium, .large])
        }
        .overlay(alignment: .top) {
            if let notice = app.notice {
                NoticeBanner(text: notice) { app.notice = nil }
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .task(id: notice) {
                        try? await Task.sleep(for: .seconds(3))
                        withAnimation { app.notice = nil }
                    }
            }
        }
        .animation(.snappy, value: app.notice)
        // Светлая/тёмная тема и акцент из «Оформления» — на всё окно,
        // включая листы и полноэкранные экраны.
        .preferredColorScheme(themes.appearance.colorScheme)
        .tint(themes.current.accentColor)
    }

    /// Экраны до основного интерфейса: заставка, вход, имя, профиль.
    private var isOnboarding: Bool {
        app.phase != .signedIn || app.needsProfileSetup
    }

    /// Шаг регистрации для индикатора; nil — индикатор не нужен
    /// (заставка, обычный вход, основной интерфейс).
    private var onboardingStep: Int? {
        switch app.phase {
        case .launching: nil
        case .signedOut: app.signUpMode ? 0 : nil
        case .needsUsername: 1
        case .signedIn: app.needsProfileSetup ? 2 : nil
        }
    }

    private var stepAnimation: Animation {
        reduceMotion ? .easeInOut(duration: 0.25) : .spring(duration: 0.65, bounce: 0.18)
    }
}

private struct SplashView: View {
    var body: some View {
        VStack(spacing: 20) {
            KilinLogo(size: 104, breathing: true)
            ProgressView()
                .staggeredAppear(1)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// Короткое сообщение поверх экрана (ошибка, «Пользователь заблокирован»).
struct NoticeBanner: View {
    var text: String
    var onClose: () -> Void

    var body: some View {
        Button(action: onClose) {
            Text(text)
                .font(.subheadline.weight(.medium))
                .multilineTextAlignment(.center)
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular, in: .capsule)
        .padding(.horizontal, 24)
        .accessibilityAddTraits(.isStaticText)
    }
}

/// Какой кадр анимации иконки сейчас показан (см. `TabIcons`).
private struct TabIconPlayback: Equatable {
    var tab: MainTab
    var frame: Int
}

struct MainTabView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.displayScale) private var displayScale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Своя аватарка картинкой: таб-бар показывает только Image, не View.
    @State private var tabAvatar: UIImage?
    @State private var tabAvatarFrames: [UIImage] = []
    @State private var iconPlayback: TabIconPlayback?
    /// Первый запуск `.task(id:)` — появление экрана, а не переключение вкладки.
    @State private var tabIconsReady = false

    var body: some View {
        @Bindable var app = app

        TabView(selection: $app.selectedTab) {
            Tab(value: MainTab.contacts) {
                ContactsTab()
            } label: {
                Label { Text("Контакты") } icon: { Image(uiImage: icon(.contacts)) }
            }

            Tab(value: MainTab.calls) {
                CallsView()
            } label: {
                Label { Text("Звонки") } icon: { Image(uiImage: icon(.calls)) }
            }
            .badge(missedCalls)

            Tab(value: MainTab.chats) {
                ChatsTab()
            } label: {
                Label { Text("Чаты") } icon: { Image(uiImage: icon(.chats)) }
            }
            .badge(app.chatList.totalUnread)

            // Роль .search — единственный способ получить отдельный
            // пузырёк справа от таб-бара; внутри — профиль и настройки.
            Tab(value: MainTab.profile, role: .search) {
                SettingsView()
            } label: {
                Label {
                    Text("Профиль")
                } icon: {
                    Image(uiImage: avatarIcon)
                }
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .tabBarMinimizeBehavior(.onScrollDown)
        .activeCallAccessory(isEnabled: app.calls.isInCall && !app.calls.isScreenPresented)
        .task(id: TabAvatar.Key(name: app.me?.displayName ?? app.myUsername, style: app.me?.style ?? .empty, scale: displayScale)) {
            let avatar = TabAvatar.render(
                name: app.me?.displayName ?? app.myUsername,
                style: app.me?.style ?? .empty,
                scale: displayScale
            )
            tabAvatar = avatar
            tabAvatarFrames = avatar.map { TabAvatar.popFrames(of: $0, scale: displayScale) } ?? []
        }
        .task(id: app.selectedTab) {
            await playIconAnimation(for: app.selectedTab)
        }
        .task {
            await app.push.refreshAuthorization()
            if app.push.authorization == .notDetermined {
                await app.push.requestAuthorization()
            }
        }
    }

    /// Пропущенные за последние сутки — счётчик на вкладке «Звонки».
    private var missedCalls: Int {
        let dayAgo = Date().addingTimeInterval(-86_400)
        return app.calls.history.records.prefix(20).filter { $0.missed && $0.date > dayAgo }.count
    }

    /// Контур у невыбранной вкладки, у выбранной — кадр анимации или заливка.
    private func icon(_ glyph: TabGlyph) -> UIImage {
        guard app.selectedTab == glyph.tab else {
            return TabIcons.outline(glyph, scale: displayScale)
        }
        if let iconPlayback, iconPlayback.tab == glyph.tab {
            let frames = TabIcons.frames(glyph, scale: displayScale)
            return frames[min(iconPlayback.frame, frames.count - 1)]
        }
        return TabIcons.filled(glyph, scale: displayScale)
    }

    private var avatarIcon: UIImage {
        if let iconPlayback, iconPlayback.tab == .profile, app.selectedTab == .profile,
           !tabAvatarFrames.isEmpty {
            return tabAvatarFrames[min(iconPlayback.frame, tabAvatarFrames.count - 1)]
        }
        return tabAvatar ?? TabAvatar.placeholder
    }

    /// Проигрывает кадры иконки выбранной вкладки. Номер кадра считается
    /// от прошедшего времени, поэтому задержки главного потока не растягивают
    /// анимацию — лишние кадры просто пропускаются. Новое переключение
    /// отменяет задачу, и анимация начинается уже на новой вкладке.
    private func playIconAnimation(for tab: MainTab) async {
        guard tabIconsReady else {
            tabIconsReady = true
            return
        }
        guard !reduceMotion else { return }
        let count = TabGlyph(tab).map { TabIcons.frames($0, scale: displayScale).count } ?? tabAvatarFrames.count
        guard count > 1 else { return }

        let clock = ContinuousClock()
        let start = clock.now
        while !Task.isCancelled {
            let frame = Int((clock.now - start) / .seconds(1) * TabIcons.framesPerSecond)
            guard frame < count - 1 else { break }
            let playback = TabIconPlayback(tab: tab, frame: frame)
            if iconPlayback != playback { iconPlayback = playback }
            try? await Task.sleep(for: .milliseconds(16))
        }
        if !Task.isCancelled { iconPlayback = nil }
    }
}

private extension View {
    /// Идущий звонок — плашкой над таб-баром, как «Сейчас играет» в Музыке.
    @ViewBuilder
    func activeCallAccessory(isEnabled: Bool) -> some View {
        if #available(iOS 26.1, *) {
            tabViewBottomAccessory(isEnabled: isEnabled) {
                ActiveCallBar()
            }
        } else {
            overlay(alignment: .bottom) {
                if isEnabled {
                    ActiveCallBar()
                        .padding(.horizontal, 16)
                        .glassEffect(.regular, in: .capsule)
                        .padding(.bottom, 64)
                }
            }
        }
    }
}

struct ContactsTab: View {
    var body: some View {
        NavigationStack {
            ContactsView()
        }
    }
}

struct ChatsTab: View {
    @Environment(AppModel.self) private var app
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        // iPad, Mac и широкое окно — две колонки, как в Сообщениях: список
        // слева, чат справа. iPhone и узкое окно в Split View — стопка экранов.
        // Путь один (`chatPath`), поэтому при смене ширины окна открытый чат
        // остаётся открытым.
        if sizeClass == .regular {
            ChatsSplitView()
        } else {
            ChatsStackView()
        }
    }
}

private struct ChatsStackView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        @Bindable var app = app

        NavigationStack(path: $app.chatPath) {
            ChatListView()
                .navigationDestination(for: ChatRoute.self) { ChatRouteView(route: $0) }
        }
        // Чат где-то в стеке — таб-бар не нужен: он наезжал на панель ввода.
        .hidesTabBar(app.chatPath.contains(where: \.isChat))
    }
}

/// Две колонки: слева список чатов, справа — первый экран из `chatPath`
/// (обычно чат), поверх него — остальные (профиль, сведения о группе).
private struct ChatsSplitView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        NavigationSplitView {
            ChatListView(isSidebar: true)
                .navigationSplitViewColumnWidth(min: 300, ideal: 360, max: 460)
        } detail: {
            NavigationStack(path: detailPath) {
                Group {
                    if let root = app.chatPath.first {
                        // id: другой чат — новый экран со своим состоянием
                        // (черновик, прокрутка), а не старый с подменённым id.
                        ChatRouteView(route: root)
                            .id(root)
                    } else {
                        ContentUnavailableView {
                            Label("Выберите чат", systemImage: "bubble.left.and.bubble.right")
                        } description: {
                            Text("Переписка откроется здесь, список останется слева.")
                        }
                    }
                }
                .navigationDestination(for: ChatRoute.self) { ChatRouteView(route: $0) }
            }
        }
        .navigationSplitViewStyle(.balanced)
    }

    /// Всё, что открыто поверх чата справа.
    private var detailPath: Binding<[ChatRoute]> {
        Binding(
            get: { Array(app.chatPath.dropFirst()) },
            set: { rest in app.chatPath = Array(app.chatPath.prefix(1)) + rest }
        )
    }
}

/// Экран по маршруту: чат, профиль или сведения о группе.
struct ChatRouteView: View {
    @Environment(AppModel.self) private var app
    var route: ChatRoute

    var body: some View {
        switch route {
        case .chat(let id):
            ChatView(chatId: id, app: app)
        case .profile(let username):
            ProfileView(username: username)
        case .groupInfo(let id):
            GroupInfoView(chatId: id)
        case .channelInfo(let id):
            ChannelInfoView(chatId: id)
        }
    }
}

extension View {
    /// Прячет таб-бар, пока в стеке открыт чат. Вешается на сам
    /// `NavigationStack`, а не на экран чата: так видимость меняется вместе
    /// с путём (в начале перехода, а не после него) и с анимацией — таб-бар
    /// выезжает, а не возникает рывком, когда анимация «назад» уже кончилась.
    func hidesTabBar(_ hidden: Bool) -> some View {
        modifier(StackTabBarVisibility(hidden: hidden))
    }
}

private struct StackTabBarVisibility: ViewModifier {
    var hidden: Bool
    @State private var isHidden = false

    func body(content: Content) -> some View {
        content
            .toolbar(isHidden ? .hidden : .automatic, for: .tabBar)
            .onChange(of: hidden, initial: true) { _, value in
                guard value != isHidden else { return }
                withAnimation(.smooth(duration: 0.3)) { isHidden = value }
            }
    }
}

/// Приглашение в группу по ссылке: аватар, название, число участников и «Вступить».
private struct InviteSheet: View {
    var invite: InvitePreview
    @Environment(AppModel.self) private var app
    @State private var joining = false

    var body: some View {
        VStack(spacing: 14) {
            AvatarView(name: invite.title, style: invite.style, size: 88)
            VStack(spacing: 4) {
                Text(invite.title)
                    .font(.title2.weight(.bold))
                    .multilineTextAlignment(.center)
                Text(invite.isChannel
                    ? L("Канал · %@", "\(Formatters.subscribers(invite.membersCount))")
                    : L("Группа · %@", "\(Formatters.members(invite.membersCount))"))
                    .foregroundStyle(.secondary)
            }
            if let about = invite.description, !about.isEmpty {
                Text(about)
                    .font(.subheadline)
                    .multilineTextAlignment(.center)
            }
            Text(invite.isChannel ? L("Вас пригласили в канал по ссылке.") : L("Вас пригласили в группу по ссылке."))
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Button {
                joining = true
                Task {
                    await app.joinInvite(invite)
                    joining = false
                }
            } label: {
                Group {
                    if joining {
                        ProgressView()
                    } else {
                        Text(invite.isChannel ? L("Подписаться") : L("Вступить в группу")).fontWeight(.semibold)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 30)
            }
            .buttonStyle(.glassProminent)
            .disabled(joining)
            Button("Не сейчас") { app.invite = nil }
                .disabled(joining)
        }
        .padding(24)
        .frame(maxHeight: .infinity)
    }
}
