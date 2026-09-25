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

struct MainTabView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        @Bindable var app = app

        TabView(selection: $app.selectedTab) {
            Tab("Контакты", systemImage: "person.crop.circle", value: MainTab.contacts) {
                ContactsTab()
            }

            Tab("Звонки", systemImage: "phone", value: MainTab.calls) {
                CallsView()
            }
            .badge(missedCalls)

            Tab("Чаты", systemImage: "bubble.left.and.bubble.right", value: MainTab.chats) {
                ChatsTab()
            }
            .badge(app.chatList.totalUnread)

            Tab("Настройки", systemImage: "gearshape", value: MainTab.settings) {
                SettingsView()
            }

            // Роль .search — единственный способ получить отдельный
            // пузырёк справа от таб-бара; внутри — свой профиль, не поиск.
            Tab("Профиль", systemImage: "person.crop.circle", value: MainTab.profile, role: .search) {
                MyProfileTab()
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .tabBarMinimizeBehavior(.onScrollDown)
        .activeCallAccessory(isEnabled: app.calls.isInCall && !app.calls.isScreenPresented)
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

struct MyProfileTab: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        NavigationStack {
            ProfileView(username: app.myUsername)
                .id(app.myUsername)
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

    var body: some View {
        @Bindable var app = app

        NavigationStack(path: $app.chatPath) {
            ChatListView()
                .navigationDestination(for: ChatRoute.self) { route in
                    switch route {
                    case .chat(let id):
                        ChatView(chatId: id, app: app)
                    case .profile(let username):
                        ProfileView(username: username)
                    case .groupInfo(let id):
                        GroupInfoView(chatId: id)
                    }
                }
        }
    }
}
