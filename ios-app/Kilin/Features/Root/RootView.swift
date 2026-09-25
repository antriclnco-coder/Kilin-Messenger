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

/// Основной интерфейс: четыре вкладки лежат друг на друге и живут всё
/// время (не теряют прокрутку и открытые экраны), видна выбранная.
/// Переключение — своей панелью `MainTabBar` на корневых экранах.
struct MainTabView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        ZStack {
            tab(.contacts) { ContactsTab() }
            tab(.calls) { CallsView() }
            tab(.chats) { ChatsTab() }
            tab(.profile) { SettingsView() }
        }
        .task {
            await app.push.refreshAuthorization()
            if app.push.authorization == .notDetermined {
                await app.push.requestAuthorization()
            }
        }
    }

    private func tab<Content: View>(_ value: MainTab, @ViewBuilder content: () -> Content) -> some View {
        let selected = app.selectedTab == value
        return content()
            .opacity(selected ? 1 : 0)
            .allowsHitTesting(selected)
            .accessibilityHidden(!selected)
            .zIndex(selected ? 1 : 0)
    }
}

struct ContactsTab: View {
    var body: some View {
        NavigationStack {
            ContactsView()
                .mainTabBar()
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
