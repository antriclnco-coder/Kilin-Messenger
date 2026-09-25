import SwiftUI

struct RootView: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        @Bindable var app = app
        @Bindable var calls = app.calls

        Group {
            switch app.phase {
            case .launching:
                SplashView()
            case .signedOut:
                AuthView()
            case .needsUsername:
                UsernameView()
            case .signedIn:
                if app.needsProfileSetup {
                    ProfileSetupView()
                } else {
                    MainTabView()
                }
            }
        }
        .animation(.smooth, value: app.phase)
        .animation(.smooth, value: app.needsProfileSetup)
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
    }
}

private struct SplashView: View {
    var body: some View {
        ZStack {
            KilinBackdrop()
            VStack(spacing: 16) {
                Image(systemName: "bubble.left.and.bubble.right.fill")
                    .font(.system(size: 56, weight: .semibold))
                    .foregroundStyle(Color(.systemBackground))
                    .frame(width: 104, height: 104)
                    .glassEffect(.regular.tint(.primary), in: .rect(cornerRadius: 28))
                ProgressView()
            }
        }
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
            Tab("Чаты", systemImage: "bubble.left.and.bubble.right", value: MainTab.chats) {
                ChatsTab()
            }
            .badge(app.chatList.totalUnread)

            Tab("Звонки", systemImage: "phone", value: MainTab.calls) {
                CallsView()
            }
            .badge(app.calls.history.records.prefix(20).filter { $0.missed && $0.date > Date().addingTimeInterval(-86_400) }.count)

            Tab("Настройки", systemImage: "gearshape", value: MainTab.settings) {
                SettingsView()
            }

            Tab(value: MainTab.search, role: .search) {
                SearchView()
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
